/**
 * MAIN-world media kernel entry (IIFE side-effect).
 * Responds to isolated-world commands via window.postMessage.
 */
import {
  buildPageMessage,
  isMediaKernelEnvelope,
  MEDIA_KERNEL_ISOLATED_SOURCE,
  MEDIA_KERNEL_PROTOCOL_VERSION,
  normalizeH5CompatMode,
  type H5CompatMode,
  type MediaKernelConfigurePayload,
  type MediaKernelStatePayload
} from './protocol';
import {
  DEFAULT_RATE_EPSILON,
  DEFAULT_STICKY_MS
} from './stickyPolicy';
import { Escalator } from './escalator';
import { MediaRegistry } from './registry';
import { RateController } from './rateController';

const DEFAULT_MAX_RATE = 16;

/**
 * Xiaohongshu's WebCodecs decode path renders through a
 * MediaStreamTrackGenerator proxy element that ignores playbackRate writes,
 * capping speed control at the native menu tiers (≤2x). The site's own codec
 * capability check honors `localStorage._closeWebCodecs = "1"`, which falls
 * back to a standard video element where direct rate writes work up to 16x.
 */
const XHS_HOSTNAME_SUFFIX = 'xiaohongshu.com';

function isXiaohongshuHost(): boolean {
  try {
    const hostname = window.location.hostname;
    return hostname === XHS_HOSTNAME_SUFFIX || hostname.endsWith(`.${XHS_HOSTNAME_SUFFIX}`);
  } catch {
    return false;
  }
}

function writeXhsStandardPlaybackFlag(): void {
  if (!isXiaohongshuHost()) return;
  try {
    window.localStorage.setItem('_closeWebCodecs', '1');
  } catch {
    // Storage access can throw (private mode, sandboxing) — the proxy-path
    // native menu fallback still covers speed control there.
  }
}

const XHS_RATE_MENU_SELECTOR = 'xg-playbackrate, .xgplayer-playbackrate';
const XHS_RATE_MENU_LABEL_SELECTOR = '.name.playback-name, .playback-name';
const XHS_RATE_TIER_EPSILON = 0.001;

function formatRateLabel(rate: number): string {
  return `${Number.isInteger(rate) ? rate : parseFloat(rate.toFixed(2))}x`;
}

/**
 * Keep the site's native rate menu honest with VidBoost-applied speeds: its
 * label only tracks the official tiers (0.5-2x), so a direct-written 3x
 * leaves a stale "2x" until the rate lands on a tier again. Sync the label
 * to the applied rate, and highlight a tier li only on an exact tier match —
 * non-tier rates deliberately highlight nothing.
 */
function syncXhsRateMenuDisplay(video: HTMLVideoElement, applied: number): void {
  if (!isXiaohongshuHost()) return;
  try {
    const scope = video.closest('.xgplayer') ?? document;
    const menu = scope.querySelector(XHS_RATE_MENU_SELECTOR);
    if (!menu) return;

    const label = menu.querySelector(XHS_RATE_MENU_LABEL_SELECTOR);
    if (label) {
      label.textContent = formatRateLabel(applied);
    }
    menu.querySelectorAll('li[cname]').forEach((item) => {
      const tier = Number(item.getAttribute('cname'));
      item.classList.toggle('selected', Number.isFinite(tier) && Math.abs(tier - applied) < XHS_RATE_TIER_EPSILON);
    });
  } catch {
    // Menu UI sync is cosmetic — never fail the rate set.
  }
}

function postToIsolated(msg: ReturnType<typeof buildPageMessage>): void {
  try {
    const origin =
      typeof window.location?.origin === 'string' && window.location.origin === 'null'
        ? '*'
        : window.location.origin;
    window.postMessage(msg, origin);
  } catch {
    window.postMessage(msg, '*');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function parseConfigure(payload: Record<string, unknown> | undefined): MediaKernelConfigurePayload {
  const src = payload ?? {};
  return {
    mode: normalizeH5CompatMode(src.mode),
    stickyMs:
      typeof src.stickyMs === 'number' && Number.isFinite(src.stickyMs)
        ? src.stickyMs
        : DEFAULT_STICKY_MS,
    maxRate:
      typeof src.maxRate === 'number' && Number.isFinite(src.maxRate) && src.maxRate > 0
        ? src.maxRate
        : DEFAULT_MAX_RATE,
    rateEpsilon:
      typeof src.rateEpsilon === 'number' && Number.isFinite(src.rateEpsilon)
        ? src.rateEpsilon
        : DEFAULT_RATE_EPSILON,
    ownsRate: src.ownsRate !== false,
    enabled: src.enabled !== false
  };
}

function readRate(payload: Record<string, unknown> | undefined): number | null {
  if (!payload) return null;
  const rate = payload.rate;
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
  return rate;
}

function readDeltaSec(payload: Record<string, unknown> | undefined): number | null {
  if (!payload) return null;
  const delta = payload.deltaSec;
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return null;
  return delta;
}

(() => {
  const g = window as unknown as Record<string, unknown>;
  const BOOT = '__VB_MEDIA_KERNEL__';
  if (g[BOOT]) return;
  g[BOOT] = true;

  // Must land before the site's player chunks evaluate so the codec
  // capability check sees the flag on this page load.
  writeXhsStandardPlaybackFlag();

  const registry = new MediaRegistry();
  const rateController = new RateController();
  const escalator = new Escalator(rateController);

  // Keep sticky lifecycle and Escalator.armed in sync (detach / primary switch / reconcile cap).
  rateController.wireLifecycle({
    resolvePrimary: () => registry.getPrimary(),
    onStickyEnd: () => escalator.disarm()
  });

  registry.start();

  const buildState = (): MediaKernelStatePayload => {
    const primary = registry.getPrimary();
    if (!primary) {
      // No primary: if sticky/arm was active, fully disarm.
      if (rateController.isStickyActive() || escalator.shouldStaySticky()) {
        escalator.onVideoGone();
      }
      return {
        hasVideo: false,
        rate: 1,
        escalated: false,
        mode: rateController.getMode()
      };
    }

    // Primary switched while sticky on a different activeVideo → end sticky + disarm.
    const active = rateController.getActiveVideo();
    if (
      rateController.isStickyActive() &&
      active &&
      active !== primary
    ) {
      escalator.disarm();
    }

    return {
      hasVideo: true,
      rate: rateController.getNativeRate(primary),
      escalated: escalator.isEscalated(),
      mode: rateController.getMode()
    };
  };

  // Capture ratechange for L1 reconcile (no prototype hook).
  window.addEventListener(
    'ratechange',
    (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLVideoElement) {
        rateController.onRateChange(target);
      }
    },
    true
  );

  // Soft focus boost: pointerdown / focusin near a video.
  const noteFocus = (event: Event) => {
    const target = event.target;
    if (target instanceof Element) {
      registry.noteUserFocus(target);
    }
  };
  window.addEventListener('pointerdown', noteFocus, true);
  window.addEventListener('focusin', noteFocus, true);

  postToIsolated(
    buildPageMessage('kernel-ready', undefined, {
      version: MEDIA_KERNEL_PROTOCOL_VERSION
    })
  );

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    if (!isMediaKernelEnvelope(event.data, MEDIA_KERNEL_ISOLATED_SOURCE)) return;

    const data = event.data as {
      type: string;
      reqId?: string;
      payload?: Record<string, unknown>;
    };
    const type = data.type;
    const reqId = typeof data.reqId === 'string' ? data.reqId : undefined;
    const payload = isRecord(data.payload) ? data.payload : undefined;

    switch (type) {
      case 'ping': {
        const state = buildState();
        postToIsolated(
          buildPageMessage('pong', reqId, {
            hasVideo: state.hasVideo,
            rate: state.rate,
            ok: true
          })
        );
        return;
      }

      case 'configure': {
        const cfg = parseConfigure(payload);
        rateController.applyConfigure(cfg);
        escalator.setMode(cfg.mode);
        // Control lost: clear sticky AND disarm Escalator (armed=false).
        if (!cfg.enabled || !cfg.ownsRate || cfg.mode === 'safe') {
          escalator.disarm();
        }
        postToIsolated(
          buildPageMessage('ack', reqId, {
            ok: true,
            mode: cfg.mode,
            ownsRate: cfg.ownsRate,
            enabled: cfg.enabled
          })
        );
        return;
      }

      case 'setPlaybackRate': {
        const mode: H5CompatMode = rateController.getMode();
        if (!rateController.getOwnsRate()) {
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: 'owns-rate-false'
            })
          );
          return;
        }
        if (mode === 'safe' || !rateController.getEnabled()) {
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: mode === 'safe' ? 'mode-safe' : 'disabled'
            })
          );
          return;
        }

        const rate = readRate(payload);
        if (rate === null) {
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: 'invalid-rate'
            })
          );
          return;
        }

        const primary = registry.getPrimary();
        if (!primary) {
          escalator.onVideoGone();
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: 'no-video'
            })
          );
          return;
        }

        const applied = rateController.setPlaybackRate(primary, rate);
        if (applied !== null) {
          escalator.onUserSetRate(applied);
          syncXhsRateMenuDisplay(primary, applied);
        }
        postToIsolated(
          buildPageMessage('ack', reqId, {
            ok: applied !== null,
            reason: applied === null ? 'set-failed' : undefined,
            rate: applied ?? undefined
          })
        );
        return;
      }

      case 'seek': {
        const deltaSec = readDeltaSec(payload);
        if (deltaSec === null) {
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: 'invalid-delta'
            })
          );
          return;
        }

        const primary = registry.getPrimary();
        if (!primary) {
          postToIsolated(
            buildPageMessage('ack', reqId, {
              ok: false,
              reason: 'no-video'
            })
          );
          return;
        }

        const ok = rateController.seek(primary, deltaSec);
        postToIsolated(
          buildPageMessage('ack', reqId, {
            ok,
            reason: ok ? undefined : 'seek-failed'
          })
        );
        return;
      }

      case 'getState': {
        const state = buildState();
        postToIsolated(buildPageMessage('state', reqId, { ...state }));
        return;
      }

      default: {
        postToIsolated(
          buildPageMessage('ack', reqId, {
            ok: false,
            reason: 'unknown-type'
          })
        );
      }
    }
  });
})();
