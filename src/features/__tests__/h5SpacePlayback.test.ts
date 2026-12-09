// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { H5Enhancer } from '../H5Enhancer';
import { DEFAULT_SETTINGS, resolveSettings } from '../../lib/settings';
import { OSD } from '../../lib/OSD';
import { MediaBridge } from '../../lib/MediaBridge';

let feature: H5Enhancer;
let video: HTMLVideoElement;
let paused: boolean;

function settings(enabled: boolean) {
    feature.updateSettings({ language: 'zh', h5_config: { spacePlaybackEnabled: enabled } });
}

function key(type: string, target: EventTarget = document.body, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent(type, {
        key: ' ', code: 'Space', bubbles: true, cancelable: true, ...options
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
}

beforeEach(() => {
    video = document.createElement('video');
    document.body.append(video);
    paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.pause = vi.fn(() => { paused = true; });
    video.play = vi.fn(async () => { paused = false; });
    vi.spyOn(OSD.getInstance(), 'show').mockImplementation(() => {});
    vi.spyOn(MediaBridge.getInstance(), 'configure').mockImplementation(() => {});
    vi.spyOn(MediaBridge.getInstance(), 'ensureReady').mockResolvedValue(true);
    feature = new H5Enhancer();
    feature.mount();
    video.dispatchEvent(new Event('play'));
});

afterEach(() => {
    feature.unmount();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

it('leaves Space to the page by default, including upgrades', () => {
    expect(DEFAULT_SETTINGS.h5_config.spacePlaybackEnabled).toBe(false);
    expect(resolveSettings({ h5_config: { speedStep: 0.5 } }).h5_config.spacePlaybackEnabled).toBe(false);
    expect(key('keydown')).toBe(false);
    expect(video.pause).not.toHaveBeenCalled();
});

it('consumes a complete press once and shows the successful state for 1.5 seconds', async () => {
    settings(true);
    expect(key('keydown')).toBe(true);
    expect(key('keydown', document.body, { repeat: true })).toBe(true);
    expect(key('keyup')).toBe(true);
    await vi.waitFor(() => expect(OSD.getInstance().show).toHaveBeenCalledWith('已暂停', video, 1500));
    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
    key('keydown');
    key('keyup');
    await vi.waitFor(() => expect(OSD.getInstance().show).toHaveBeenLastCalledWith('已播放', video, 1500));
});

it('leaves text entry, focused buttons, composing, modified keys and missing video alone', () => {
    settings(true);
    for (const tag of ['input', 'textarea', 'button']) {
        const target = document.body.appendChild(document.createElement(tag));
        expect(key('keydown', target)).toBe(false);
    }
    expect(key('keydown', document.body, { shiftKey: true })).toBe(false);
    expect(key('keydown', document.body, { isComposing: true })).toBe(false);
    video.remove();
    expect(key('keydown')).toBe(false);
    expect(key('keyup')).toBe(false);
});

it('does not announce a rejected play request', async () => {
    settings(true);
    paused = true;
    video.play = vi.fn().mockRejectedValue(new Error('play blocked'));
    expect(key('keydown')).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(OSD.getInstance().show).not.toHaveBeenCalled();
});

it('keeps the newest pause feedback when an earlier play request finishes late', async () => {
    settings(true);
    paused = true;
    let finishPlay!: () => void;
    video.play = vi.fn(() => {
        paused = false;
        return new Promise<void>(resolve => { finishPlay = resolve; });
    });
    key('keydown');
    key('keyup');
    key('keydown');
    key('keyup');
    finishPlay();
    await vi.waitFor(() => expect(OSD.getInstance().show).toHaveBeenCalledWith('已暂停', video, 1500));
    expect(OSD.getInstance().show).toHaveBeenCalledTimes(1);
});

it('passes the next press back to the site when the option is turned off', () => {
    settings(true);
    expect(key('keydown')).toBe(true);
    expect(key('keyup')).toBe(true);
    settings(false);
    expect(key('keydown')).toBe(false);
    expect(key('keyup')).toBe(false);
    expect(video.play).not.toHaveBeenCalled();
});
