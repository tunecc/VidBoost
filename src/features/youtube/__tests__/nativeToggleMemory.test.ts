import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildNativeToggleRestoreKey,
    isSameNativeToggleMemory,
    mergeNativeToggleMemory,
    normalizeNativeToggleChannelKey,
    normalizeNativeToggleMemory,
    resolveNativeToggleMemory,
    type NativeSubtitleToggleMemory
} from '../nativeToggleMemory.ts';

describe('normalizeNativeToggleChannelKey', () => {
    it('trims and lowercases channel keys', () => {
        assert.equal(normalizeNativeToggleChannelKey('  UCAbC123  '), 'ucabc123');
    });

    it('returns null for empty or non-string values', () => {
        assert.equal(normalizeNativeToggleChannelKey('   '), null);
        assert.equal(normalizeNativeToggleChannelKey(null), null);
        assert.equal(normalizeNativeToggleChannelKey(42), null);
    });
});

describe('normalizeNativeToggleMemory', () => {
    it('drops invalid fields and normalizes channel keys', () => {
        assert.deepEqual(
            normalizeNativeToggleMemory({
                defaultEnabled: 'yes',
                channels: {
                    ' UCOld ': true,
                    'UCOff': false,
                    'UCBad': 1
                }
            }),
            {
                defaultEnabled: undefined,
                channels: { ucold: true, ucoff: false }
            }
        );
    });

    it('keeps legacy global-only data readable', () => {
        assert.deepEqual(normalizeNativeToggleMemory({ defaultEnabled: false }), {
            defaultEnabled: false,
            channels: {}
        });
    });

    it('returns empty memory for corrupt values', () => {
        assert.deepEqual(normalizeNativeToggleMemory(null), { defaultEnabled: undefined, channels: {} });
        assert.deepEqual(normalizeNativeToggleMemory('x'), { defaultEnabled: undefined, channels: {} });
        assert.deepEqual(normalizeNativeToggleMemory([true]), { defaultEnabled: undefined, channels: {} });
    });
});

describe('mergeNativeToggleMemory', () => {
    const base: NativeSubtitleToggleMemory = {
        defaultEnabled: false,
        channels: { uca: false }
    };

    it('writes only the channel record in by-channel mode', () => {
        const next = mergeNativeToggleMemory(base, { byChannel: true, channelKey: 'UCB' }, true);
        assert.deepEqual(next, {
            defaultEnabled: false,
            channels: { uca: false, ucb: true }
        });
    });

    it('writes only the global record in global mode', () => {
        const next = mergeNativeToggleMemory(base, { byChannel: false, channelKey: 'ucb' }, true);
        assert.deepEqual(next, {
            defaultEnabled: true,
            channels: { uca: false }
        });
    });

    it('does not write when by-channel mode has no channel key', () => {
        assert.deepEqual(mergeNativeToggleMemory(base, { byChannel: true, channelKey: '  ' }, true), base);
    });

    it('does not mutate the input memory', () => {
        const input: NativeSubtitleToggleMemory = { defaultEnabled: true, channels: { uca: true } };
        mergeNativeToggleMemory(input, { byChannel: true, channelKey: 'ucb' }, false);
        assert.deepEqual(input, { defaultEnabled: true, channels: { uca: true } });
    });
});

describe('resolveNativeToggleMemory', () => {
    const memory: NativeSubtitleToggleMemory = {
        defaultEnabled: true,
        channels: { uca: false }
    };

    it('prefers the channel record and normalizes the lookup key', () => {
        assert.equal(resolveNativeToggleMemory(memory, { byChannel: true, channelKey: ' UCA ' }), false);
    });

    it('falls back to the global record when the channel has none', () => {
        assert.equal(resolveNativeToggleMemory(memory, { byChannel: true, channelKey: 'ucb' }), true);
    });

    it('falls back to the global record when the channel key is unknown', () => {
        assert.equal(resolveNativeToggleMemory(memory, { byChannel: true, channelKey: null }), true);
    });

    it('ignores channel records in global mode', () => {
        assert.equal(resolveNativeToggleMemory(memory, { byChannel: false, channelKey: 'uca' }), true);
    });

    it('returns null when nothing is remembered', () => {
        assert.equal(
            resolveNativeToggleMemory({ defaultEnabled: undefined, channels: {} }, { byChannel: true, channelKey: 'uca' }),
            null
        );
    });
});

describe('buildNativeToggleRestoreKey', () => {
    it('separates videos, modes and channels', () => {
        const channelKey = buildNativeToggleRestoreKey({ videoId: 'v1', byChannel: true, channelKey: 'UC A' });
        const globalKey = buildNativeToggleRestoreKey({ videoId: 'v1', byChannel: false, channelKey: 'uc a' });
        const otherVideo = buildNativeToggleRestoreKey({ videoId: 'v2', byChannel: true, channelKey: 'uc a' });

        assert.equal(channelKey, 'v1|channel|uc a');
        assert.notEqual(channelKey, globalKey);
        assert.notEqual(channelKey, otherVideo);
    });
});

describe('isSameNativeToggleMemory', () => {
    it('compares default and channel records regardless of key order', () => {
        assert.equal(
            isSameNativeToggleMemory(
                { defaultEnabled: true, channels: { uca: true, ucb: false } },
                { defaultEnabled: true, channels: { ucb: false, uca: true } }
            ),
            true
        );
    });

    it('detects differences', () => {
        assert.equal(
            isSameNativeToggleMemory(
                { defaultEnabled: true, channels: {} },
                { defaultEnabled: false, channels: {} }
            ),
            false
        );
        assert.equal(
            isSameNativeToggleMemory(
                { defaultEnabled: true, channels: { uca: true } },
                { defaultEnabled: true, channels: { uca: false } }
            ),
            false
        );
    });
});
