/**
 * xgplayer WebCodecs proxy video support.
 *
 * Xiaohongshu (and other xgplayer-based sites) may mount videos with
 * `usewcs="1"`: the element is a decode proxy whose `playbackRate` writes
 * are ignored by the WebCodecs render path, so setting the property sticks
 * while playback speed never changes. The only effective lever there is the
 * player's own rate menu (`li[cname]`), limited to its official tiers
 * (0.5 / 0.75 / 1 / 1.5 / 2).
 */

const XGPLAYER_CONTAINER_SELECTOR = '.xgplayer';
const RATE_MENU_ITEM_SELECTOR = 'li[cname]';

export function isWebCodecsProxyVideo(video: HTMLVideoElement): boolean {
  try {
    return video.getAttribute('usewcs') === '1';
  } catch {
    return false;
  }
}

/** Pick the tier closest to `rate`; ties round down to the slower tier. */
export function pickNearestMenuTier(tiers: Array<number | null>, rate: number): number | null {
  let best: number | null = null;
  for (const tier of tiers) {
    if (tier === null || !Number.isFinite(tier) || tier <= 0) continue;
    if (
      best === null
      || Math.abs(tier - rate) < Math.abs(best - rate)
      || (Math.abs(tier - rate) === Math.abs(best - rate) && tier < best)
    ) {
      best = tier;
    }
  }
  return best;
}

function parseMenuTier(item: Element): number | null {
  const raw = Number(item.getAttribute('cname'));
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

/**
 * Apply a rate through the player's native rate menu. Returns the applied
 * tier, or null when the menu is unavailable (caller falls back to a direct
 * write). Clicks only happen when the target tier is not already selected.
 */
export function applyRateViaXgplayerMenu(
  video: HTMLVideoElement,
  rate: number
): number | null {
  try {
    const scope: ParentNode = video.closest(XGPLAYER_CONTAINER_SELECTOR) ?? document;
    const items = Array.from(scope.querySelectorAll<HTMLElement>(RATE_MENU_ITEM_SELECTOR));
    if (!items.length) return null;

    const tier = pickNearestMenuTier(items.map(parseMenuTier), rate);
    if (tier === null) return null;

    const target = items.find((item) => parseMenuTier(item) === tier);
    if (!target) return null;
    // Proxy elements' playbackRate property is decoupled from actual playback
    // (a MediaStream-driven video can read 1x while playing at 2x), so the
    // element rate must not gate the click — always click; a redundant click
    // just re-applies the same tier.
    target.click();
    return tier;
  } catch {
    return null;
  }
}
