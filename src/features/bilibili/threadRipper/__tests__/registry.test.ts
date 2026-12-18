import { describe, expect, it } from 'vitest';
import { filesOf, findFile, ingestPlayinfo, noteHost, toMediaAddress, upgcxcodeHosts } from '../player/registry';

const VIDEO_PATHNAME = '/upgcxcode/21/07/268854021/Bd1/Bd1-1-30080.m4s';
const AUDIO_PATHNAME = '/upgcxcode/21/07/268854021/Bd1/Bd1-1-30280.m4s';

const videoPlayinfo = {
    code: 0,
    data: {
        dash: {
            video: [{
                id: 80,
                baseUrl: `https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`,
                backupUrl: [`https://upos-sz-mirror0814.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v2&os=0814`],
                bandwidth: 2000000,
                mimeType: 'video/mp4',
                codecs: 'avc1.640032',
                SegmentBase: { Initialization: '0-1011', indexRange: '1012-1500' }
            }],
            audio: [{
                id: 30280,
                baseUrl: `https://upos-sz-mirrorali.bilivideo.com${AUDIO_PATHNAME}?deadline=1728000000&upsig=a1&os=aliob`,
                bandwidth: 320000,
                mimeType: 'audio/mp4',
                codecs: 'mp4a.40.2',
                SegmentBase: { Initialization: '0-906', indexRange: '907-1200' }
            }]
        }
    }
};

function findAt(url: string) {
    return findFile(toMediaAddress(new URL(url)));
}

describe('threadRipper playinfo registry', () => {
    it('ingests a normal DASH playinfo into video and audio MediaFiles', () => {
        ingestPlayinfo(videoPlayinfo, 'normal playinfo');

        const video = findAt(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`);
        const audio = findAt(`https://upos-sz-mirrorali.bilivideo.com${AUDIO_PATHNAME}?deadline=1728000000&upsig=a1&os=aliob`);
        expect(video).not.toBeNull();
        expect(audio).not.toBeNull();

        expect(video!.kind).toBe('video');
        expect(video!.codecs).toBe('avc1.640032');
        expect(video!.bandwidth).toBe(2000000);
        expect(video!.segmentBase).toEqual({
            init: { start: 0, end: 1011 },
            index: { start: 1012, end: 1500 }
        });
        expect(video!.addresses.length).toBe(2);
        expect(video!.addresses[0].href).toBe(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`);
        expect(video!.addresses[0].hostname).toBe('upos-sz-mirrorali.bilivideo.com');
        expect(video!.addresses[0].pathname).toBe(VIDEO_PATHNAME);
        expect(video!.addresses[0].key).toBe(`${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`);
        expect(video!.addresses[0].class).toBe('mirror');
        expect(video!.addresses[0].deadline).toBe(1728000000);
        expect(video!.addresses[1].hostname).toBe('upos-sz-mirror0814.bilivideo.com');
        expect(video!.key).toMatch(/^file-\d+$/);
        expect(video!.videoKey).toMatch(/^video-\d+$/);
        // every representation of one playinfo shares the videoKey
        expect(audio!.kind).toBe('audio');
        expect(audio!.codecs).toBe('mp4a.40.2');
        expect(audio!.addresses.length).toBe(1);
        expect(audio!.videoKey).toBe(video!.videoKey);

        // filesOf returns the files of a video, and an empty array for an unknown video
        const files = filesOf(video!.videoKey);
        expect(files.length).toBe(2);
        expect(files.map(f => f.key)).toEqual([video!.key, audio!.key]);
        expect(filesOf('unknown-video-key')).toEqual([]);
    });

    it('collects mirror and bcache hosts into upgcxcodeHosts', () => {
        ingestPlayinfo(videoPlayinfo, 'host collection');
        expect(upgcxcodeHosts.has('upos-sz-mirrorali.bilivideo.com')).toBe(true);
        expect(upgcxcodeHosts.has('upos-sz-mirror0814.bilivideo.com')).toBe(true);

        noteHost(toMediaAddress(new URL(`https://cn-sccd-cu-01-01.bilivideo.com${VIDEO_PATHNAME}?upsig=abc`)));
        expect(upgcxcodeHosts.has('cn-sccd-cu-01-01.bilivideo.com')).toBe(true);

        // non-mirror/bcache classes are not collected
        const mcdnTf = toMediaAddress(new URL('https://113.194.35.225:4483/v1/resource?upsig=abc'));
        expect(mcdnTf.class).toBe('mcdn-tf');
        noteHost(mcdnTf);
        expect(upgcxcodeHosts.has('113.194.35.225')).toBe(false);
    });

    it('reuses the file and video keys when the same pathnames are ingested again', () => {
        ingestPlayinfo(videoPlayinfo, 'first ingest');
        const firstVideo = findAt(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`)!;
        const firstAudio = findAt(`https://upos-sz-mirrorali.bilivideo.com${AUDIO_PATHNAME}?deadline=1728000000&upsig=a1&os=aliob`)!;

        const reSignedPlayinfo = {
            code: 0,
            data: {
                dash: {
                    video: [{
                        ...videoPlayinfo.data.dash.video[0],
                        baseUrl: `https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728900000&upsig=fresh&os=aliob`
                    }],
                    audio: [{
                        ...videoPlayinfo.data.dash.audio[0],
                        baseUrl: `https://upos-sz-mirrorali.bilivideo.com${AUDIO_PATHNAME}?deadline=1728900000&upsig=fresh&os=aliob`
                    }]
                }
            }
        };
        ingestPlayinfo(reSignedPlayinfo, 're-signed ingest');
        const secondVideo = findAt(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728900000&upsig=fresh&os=aliob`)!;
        const secondAudio = findAt(`https://upos-sz-mirrorali.bilivideo.com${AUDIO_PATHNAME}?deadline=1728900000&upsig=fresh&os=aliob`)!;

        expect(secondVideo.key).toBe(firstVideo.key);
        expect(secondVideo.videoKey).toBe(firstVideo.videoKey);
        expect(secondAudio.key).toBe(firstAudio.key);
        // the addresses themselves are the fresher ones
        expect(secondVideo.addresses[0].key).not.toBe(firstVideo.addresses[0].key);
        expect(secondVideo.addresses[0].deadline).toBe(1728900000);
    });

    it('ingests the bangumi result.video_info.dash shape', () => {
        const videoUrl = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/33/09/999999999/Ep1/Ep1-1-30080.m4s?deadline=1728000000&upsig=epv';
        const audioUrl = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/33/09/999999999/Ep1/Ep1-1-30280.m4s?deadline=1728000000&upsig=epa';
        ingestPlayinfo({
            code: 0,
            result: {
                video_info: {
                    dash: {
                        video: [{
                            baseUrl: videoUrl,
                            bandwidth: 1500000,
                            mimeType: 'video/mp4',
                            codecs: 'hev1.1.6.L120.90',
                            SegmentBase: { Initialization: '0-951', indexRange: '952-1400' }
                        }],
                        audio: [{
                            baseUrl: audioUrl,
                            bandwidth: 320000,
                            mimeType: 'audio/mp4',
                            codecs: 'mp4a.40.2'
                        }]
                    }
                }
            }
        }, 'bangumi playinfo');
        const video = findAt(videoUrl);
        const audio = findAt(audioUrl);
        expect(video).not.toBeNull();
        expect(audio).not.toBeNull();
        expect(video!.kind).toBe('video');
        expect(video!.codecs).toBe('hev1.1.6.L120.90');
        // a representation without SegmentBase has a null one
        expect(audio!.segmentBase).toBeNull();
        expect(filesOf(video!.videoKey).length).toBe(2);
    });

    it('ingests dolby and flac audio representations', () => {
        const videoUrl = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/44/00/111111111/V/V-1-30080.m4s?deadline=1728000000&upsig=dv';
        const dolbyUrl = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/44/00/111111111/A/A-1-30251.m4s?deadline=1728000000&upsig=dd';
        const flacUrl = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/44/00/111111111/A/A-1-30250.m4s?deadline=1728000000&upsig=df';
        ingestPlayinfo({
            code: 0,
            data: {
                dash: {
                    video: [{
                        baseUrl: videoUrl,
                        bandwidth: 2000000,
                        mimeType: 'video/mp4',
                        codecs: 'avc1.640032'
                    }],
                    audio: [],
                    dolby: {
                        audio: [{
                            baseUrl: dolbyUrl,
                            bandwidth: 768000,
                            mimeType: 'audio/mp4',
                            codecs: 'ec-3'
                        }]
                    },
                    flac: {
                        audio: {
                            baseUrl: flacUrl,
                            bandwidth: 1200000,
                            mimeType: 'audio/mp4',
                            codecs: 'fLaC'
                        }
                    }
                }
            }
        }, 'dolby/flac playinfo');
        const video = findAt(videoUrl)!;
        const dolby = findAt(dolbyUrl)!;
        const flac = findAt(flacUrl)!;
        expect(filesOf(video.videoKey).length).toBe(3);
        expect(filesOf(video.videoKey).filter(f => f.kind === 'audio').map(f => f.codecs)).toEqual(['ec-3', 'fLaC']);
        expect(dolby.videoKey).toBe(video.videoKey);
        expect(flac.videoKey).toBe(video.videoKey);
    });

    it('returns without throwing for a JSON that is not a DASH playinfo', () => {
        expect(ingestPlayinfo({ code: -404, message: '啥都木有' }, 'error response')).toBeUndefined();
        expect(ingestPlayinfo({ code: 0, data: { durl: [] } }, 'legacy durl playinfo')).toBeUndefined();
    });

    it('finds the newest file listed for an ingested pathname', () => {
        ingestPlayinfo(videoPlayinfo, 'findFile source');
        const address = toMediaAddress(new URL(`https://upos-sz-mirrorali.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v1&os=aliob`));
        const found = findFile(address);
        expect(found).not.toBeNull();
        expect(found!.addresses.map(a => a.href)).toContain(`https://upos-sz-mirror0814.bilivideo.com${VIDEO_PATHNAME}?deadline=1728000000&upsig=v2&os=0814`);

        const unknown = toMediaAddress(new URL(`https://upos-sz-mirrorali.bilivideo.com/upgcxcode/00/00/0/None/none.m4s?x=1`));
        expect(findFile(unknown)).toBeNull();
    });
});
