import { afterEach, describe, expect, it } from 'vitest';
import { CandidateTier, findCandidate, isCandidateUsable, mediaCandidates, setRegionPreference } from '../player/candidates';
import type { MediaCandidate } from '../player/candidates';
import { findFile, ingestPlayinfo, noteHost, toMediaAddress } from '../player/registry';
import type { MediaFile } from '../player/registry';
import { MediaOutcome, recordOutcome } from '../player/hostModel';

const VIDEO_PATHNAME = '/upgcxcode/51/02/368854051/Cd1/Cd1-1-30080.m4s';

function playinfoOf(baseUrl: string, backupUrl?: string) {
    return {
        code: 0,
        data: {
            dash: {
                video: [{
                    id: 80,
                    baseUrl,
                    ...(backupUrl ? { backupUrl: [backupUrl] } : {}),
                    bandwidth: 2000000,
                    mimeType: 'video/mp4',
                    codecs: 'avc1.640032',
                    SegmentBase: { Initialization: '0-1011', indexRange: '1012-1500' }
                }],
                audio: []
            }
        }
    };
}

function ingestFile(baseUrl: string, backupUrl?: string): MediaFile {
    ingestPlayinfo(playinfoOf(baseUrl, backupUrl), 'candidates test');
    const file = findFile(toMediaAddress(new URL(baseUrl)));
    expect(file).not.toBeNull();
    expect(file!.addresses.length).toBeGreaterThan(0);
    return file!;
}

afterEach(() => {
    setRegionPreference('auto');
});

describe('threadRipper region preference', () => {
    const MIRROR_PATH = '/upgcxcode/51/02/368854051/Cd1/Cd1-1-30080.m4s';

    it('mainland preference restricts swap targets to mainland hosts', () => {
        setRegionPreference('mainland');
        const file = ingestFile(`https://upos-sz-mirrorcosov.bilivideo.com${MIRROR_PATH}?deadline=1728000000&upsig=r1&os=cosov`);
        const candidates = mediaCandidates(null, file);
        const swaps = candidates.filter(c => c.hostname !== 'upos-sz-mirrorcosov.bilivideo.com');
        expect(swaps.length).toBeGreaterThan(0);
        for (const swap of swaps) {
            expect(/ov\.bilivideo\.com$|akamaized\.net$/.test(swap.hostname) || swap.hostname.startsWith('cn-hk-')).toBe(false);
        }
    });

    it('overseas preference restricts swap targets to overseas hosts', () => {
        setRegionPreference('overseas');
        const file = ingestFile(`https://upos-sz-mirrorcos.bilivideo.com${MIRROR_PATH}?deadline=1728000000&upsig=r2&os=cos`);
        const candidates = mediaCandidates(null, file);
        const swaps = candidates.filter(c => c.hostname !== 'upos-sz-mirrorcos.bilivideo.com');
        expect(swaps.length).toBeGreaterThan(0);
        for (const swap of swaps) {
            expect(swap.hostname.startsWith('upos-sz-mirror') && !/ov\.bilivideo\.com$/.test(swap.hostname)).toBe(false);
        }
    });

    it('demotes non-preferred listed addresses to RegionFallback instead of dropping them', () => {
        setRegionPreference('mainland');
        const file = ingestFile(`https://upos-sz-mirrorcosov.bilivideo.com${MIRROR_PATH}?deadline=1728000000&upsig=r3&os=cosov`);
        const candidates = mediaCandidates(null, file);
        const listed = candidates.find(c => c.hostname === 'upos-sz-mirrorcosov.bilivideo.com');
        expect(listed).toBeDefined();
        expect(listed!.tier).toBe(CandidateTier.RegionFallback);
        const preferred = candidates.filter(c => c.tier < CandidateTier.RegionFallback);
        expect(preferred.length).toBeGreaterThan(0);
    });

    it('keeps the whole pool when no preferred-region candidate exists (Akamai is not swapped)', () => {
        setRegionPreference('mainland');
        const file = ingestFile(`https://upos-sz-mirrorakam.akamaized.net${MIRROR_PATH}?deadline=1728000000&upsig=r4`);
        const candidates = mediaCandidates(null, file);
        // Akamai is never a swap target, so the only candidate is the listed overseas address;
        // with no preferred-region candidate there is nothing to demote it below.
        expect(candidates.length).toBe(1);
        expect(candidates[0].hostname).toBe('upos-sz-mirrorakam.akamaized.net');
        expect(candidates[0].tier).toBe(CandidateTier.ListedMirror);
    });

    it('leaves tiers untouched when no preferred-region candidate exists for a file', () => {
        // 非 upgcxcode 路径的文件没有任何换签候选可被地区过滤，hasPreferred=false → 不降级
        setRegionPreference('mainland');
        const file = ingestFile(`https://upos-sz-mirrorcosov.bilivideo.com/video/99/91/137649199/137649199-1-100023.m4s?deadline=1728000000&upsig=w9&os=cosov`);
        const candidates = mediaCandidates(null, file);
        expect(candidates.length).toBeGreaterThan(0);
        expect(candidates.every(c => c.tier !== CandidateTier.RegionFallback)).toBe(true);
        const listed = candidates.find(c => c.hostname === 'upos-sz-mirrorcosov.bilivideo.com');
        expect(listed).toBeDefined();
        expect(listed!.tier).toBe(CandidateTier.ListedMirror);
    });

    it('auto keeps candidate construction region-agnostic', () => {
        setRegionPreference('auto');
        const file = ingestFile(`https://upos-sz-mirrorcosov.bilivideo.com${MIRROR_PATH}?deadline=1728000000&upsig=r5&os=cosov`);
        const candidates = mediaCandidates(null, file);
        expect(candidates.some(c => c.hostname.startsWith('cn-hk-'))).toBe(true);
        expect(candidates.some(c => c.hostname.endsWith('.akamaized.net'))).toBe(false);
        const listed = candidates.find(c => c.hostname === 'upos-sz-mirrorcosov.bilivideo.com');
        expect(listed!.tier).not.toBe(CandidateTier.RegionFallback);
    });
});

describe('threadRipper candidate tiers', () => {
    it('orders the tiers from listed mirrors to region fallback', () => {
        const tiers = [
            CandidateTier.ListedMirror,
            CandidateTier.ListedBcache,
            CandidateTier.Mirror,
            CandidateTier.Bcache,
            CandidateTier.Source,
            CandidateTier.Proxy,
            CandidateTier.P2P,
            CandidateTier.RegionFallback
        ];
        expect(tiers).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });
});

describe('threadRipper mediaCandidates', () => {
    it('generates the same upgcxcode signature on several known hosts', () => {
        const file = ingestFile(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=c1&os=aliob`);
        const candidates = mediaCandidates(null, file);

        // the listed address itself
        expect(candidates.some(c => c.hostname === 'upos-sz-mirrorali.bilivideo.com' && c.tier === CandidateTier.ListedMirror)).toBe(true);

        // the same signed path moved onto other known upgcxcode hosts (seeds and the file's own set)
        const key = `${VIDEO_PATHNAME}?deadline=1728000000&upsig=c1&os=aliob`;
        for (const hostname of [
            'upos-sz-mirrorbos.bilivideo.com',
            'upos-sz-staticcos-cmask.bilivideo.com',
            'cn-hk-eq-01-09.bilivideo.com',
            'cn-hk-eq-01-13.bilivideo.com'
        ]) {
            const swapped = candidates.find(c => c.hostname === hostname);
            expect(swapped, hostname).toBeDefined();
            expect(swapped!.key).toBe(key);
            expect(swapped!.tier).toBe(hostname.startsWith('upos-') ? CandidateTier.Mirror : CandidateTier.Bcache);
            expect(swapped!.p2p).toBe(false);
            expect(swapped!.href).toBe(`https://${hostname}${key}`);
        }
        // removed from upstream seeds: upos-sz-mirrorhw redirects to P2P; Akamai is never a swap target
        expect(candidates.some(c => c.hostname === 'upos-sz-mirrorhw.bilivideo.com')).toBe(false);
        expect(candidates.some(c => c.hostname.endsWith('.akamaized.net'))).toBe(false);

        // the listed one on its own host wins the dedupe: it stays the listed tier
        expect(candidates.filter(c => c.href === `https://upos-sz-mirrorali.bilivideo.com${key}`).length).toBe(1);
    });

    it('never swaps signatures onto P2P hosts and keeps listed P2P addresses as P2P tier', () => {
        // upos-sz-mirror14b.bilivideo.com matches mirrorRegex but is a known P2P host
        const file = ingestFile(`https://upos-sz-mirror14b.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=p1&os=p2p`);
        const candidates = mediaCandidates(null, file);

        const listed = candidates.find(c => c.hostname === 'upos-sz-mirror14b.bilivideo.com');
        expect(listed).toBeDefined();
        expect(listed!.tier).toBe(CandidateTier.P2P);
        expect(listed!.p2p).toBe(true);

        // the signature itself is still swapped onto every non-P2P upgcxcode host
        const key = `${VIDEO_PATHNAME}?deadline=1728000000&upsig=p1&os=p2p`;
        const swapped = candidates.find(c => c.hostname === 'upos-sz-mirror08c.bilivideo.com');
        expect(swapped).toBeDefined();
        expect(swapped!.key).toBe(key);
        expect(swapped!.p2p).toBe(false);

        // no swap target is a P2P host
        for (const candidate of candidates) {
            if (candidate.hostname === 'upos-sz-mirror14b.bilivideo.com') {
                expect(candidate.p2p).toBe(true);
                expect(candidate.tier).toBe(CandidateTier.P2P);
            }
        }
        expect(candidates.filter(c => c.tier === CandidateTier.P2P).length).toBe(1);
    });

    it('uses an Akamai address as listed and never swaps onto any Akamai host', () => {
        const akamUrl = `https://upos-sz-mirrorakam.akamaized.net${VIDEO_PATHNAME}?deadline=1728000000&hdnts=exp=1728000000~hmac=abc123`;
        const file = ingestFile(akamUrl);
        expect(file.addresses[0].hostname).toBe('upos-sz-mirrorakam.akamaized.net');

        // a second akam host, learned from a URL seen outside any playinfo
        noteHost(toMediaAddress(new URL(`https://upos-sz-mirrorakam02.akamaized.net${VIDEO_PATHNAME}?deadline=1728000000&hdnts=exp=1728000000~hmac=xyz`)));

        const candidates = mediaCandidates(null, file);
        expect(candidates.length).toBe(1);
        expect(candidates[0].hostname).toBe('upos-sz-mirrorakam.akamaized.net');
        expect(candidates[0].tier).toBe(CandidateTier.ListedMirror);

        // an upos signature is never moved onto an Akamai host either
        const uposFile = ingestFile(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}2?deadline=1728000000&upsig=c2&os=aliob`);
        const uposCandidates = mediaCandidates(null, uposFile);
        expect(uposCandidates.some(c => c.hostname.endsWith('.akamaized.net'))).toBe(false);
    });

    it('does not swap wrapped /v1/resource/upgcxcode addresses to other hosts', () => {
        const wrapped = ingestFile(`https://xy220x202x9x135xy.mcdn.bilivideo.cn:8082/v1/resource${VIDEO_PATHNAME}?deadline=1728000000&upsig=w1&os=mcdn`);
        const candidates = mediaCandidates(null, wrapped);

        expect(candidates.length).toBe(1);
        expect(candidates[0].hostname).toBe('xy220x202x9x135xy.mcdn.bilivideo.cn');
        expect(candidates[0].key.startsWith('/v1/resource/upgcxcode/')).toBe(true);
        expect(candidates[0].class).toBe('mcdn-tf');
        expect(candidates[0].tier).toBe(CandidateTier.P2P);
        expect(candidates[0].p2p).toBe(true);
    });
});

describe('threadRipper isCandidateUsable', () => {
    const nowSec = 1728000000;
    const now = nowSec * 1000;

    function candidateOf(overrides: Partial<MediaCandidate>): MediaCandidate {
        return {
            href: 'https://upos-sz-mirrorali.bilivideo.com/x.m4s?upsig=u',
            hostname: 'upos-sz-mirrorali.bilivideo.com',
            pathname: '/x.m4s',
            key: '/x.m4s?upsig=u',
            class: 'mirror',
            deadline: 0,
            tier: CandidateTier.Mirror,
            p2p: false,
            ...overrides
        };
    }

    it('accepts an address with no known deadline', () => {
        expect(isCandidateUsable(candidateOf({}), null, now, nowSec)).toBe(true);
    });

    it('rejects an address expiring within the 60s signature margin', () => {
        expect(isCandidateUsable(candidateOf({ deadline: nowSec + 120 }), null, now, nowSec)).toBe(true);
        expect(isCandidateUsable(candidateOf({ deadline: nowSec + 59 }), null, now, nowSec)).toBe(false);
        expect(isCandidateUsable(candidateOf({ deadline: nowSec + 61 }), null, now, nowSec)).toBe(true);
    });

    it('rejects a host that lacks the file, while a missing file has no exclusion to honour', () => {
        const file = ingestFile(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}4?deadline=1728000000&upsig=r1&os=aliob`);
        const lackingHost = 'candidates-lacking-host.bilivideo.com';
        recordOutcome({ hostname: lackingHost, href: `https://${lackingHost}/whatever.m4s?upsig=w` }, file, MediaOutcome.Missing, now, false);
        expect(isCandidateUsable(candidateOf({ hostname: lackingHost }), file, now, nowSec)).toBe(false);
        // with no file there is no exclusion to honour
        expect(isCandidateUsable(candidateOf({ hostname: lackingHost }), null, now, nowSec)).toBe(true);
    });

    it('excludes only the refused signed address for 60s, not the whole host', () => {
        const file = ingestFile(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}5?deadline=1728000000&upsig=f1&os=aliob`);
        const host = 'candidates-refused-host.bilivideo.com';
        const refusedHref = `https://${host}/refused.m4s?upsig=r`;
        const otherHref = `https://${host}/other.m4s?upsig=o`;
        recordOutcome({ hostname: host, href: refusedHref }, file, MediaOutcome.Refused, now, false);

        expect(isCandidateUsable(candidateOf({ hostname: host, href: refusedHref, key: '/refused.m4s?upsig=r' }), file, now, nowSec)).toBe(false);
        expect(isCandidateUsable(candidateOf({ hostname: host, href: otherHref, key: '/other.m4s?upsig=o' }), file, now, nowSec)).toBe(true);
        expect(isCandidateUsable(candidateOf({ hostname: host, href: refusedHref, key: '/refused.m4s?upsig=r' }), file, now + 60 * 1000, nowSec + 60)).toBe(true);
    });

    it('finds the candidate a request stands for', () => {
        const file = ingestFile(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}6?deadline=1728000000&upsig=f2&os=aliob`);
        const candidates = mediaCandidates(null, file);
        const found = findCandidate(candidates, file.addresses[0]);
        expect(found).toBeDefined();
        expect(found!.hostname).toBe(file.addresses[0].hostname);
        expect(found!.key).toBe(file.addresses[0].key);
        expect(findCandidate(candidates, { ...file.addresses[0], hostname: 'none.bilivideo.com' })).toBeNull();
    });
});
