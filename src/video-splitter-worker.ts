/// <reference lib="webworker" />

/*! Mediabunny is licensed under MPL-2.0. Source: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz */
import {
    BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4,
    Mp4OutputFormat, Output, QTFF, WEBM,
} from 'mediabunny';

export type SplitRequest = { file: File; seconds: number };
export type SplitUpdate =
    | { type: 'part'; part: number; count: number; compatibility: boolean }
    | { type: 'codecs'; video: string; audio: string }
    | { type: 'progress'; fraction: number }
    | { type: 'clip'; part: number; filename: string; blob: Blob }
    | { type: 'done'; count: number; copied: boolean }
    | { type: 'error'; message: string };

const worker = self as unknown as DedicatedWorkerGlobalScope;
const send = (update: SplitUpdate) => worker.postMessage(update);

class SplitError extends Error {}

const codecNames: Record<string, string> = {
    avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC',
    av01: 'AV1', vp09: 'VP9', vp08: 'VP8', mp4a: 'AAC', opus: 'Opus',
};

async function reportCodecs(output: Output) {
    // The muxer knows the actual output codecs once the first packets arrive.
    const mime = await output.getMimeType();
    const codecs = mime.match(/codecs="([^"]+)"/)?.[1].split(/,\s*/) ?? [];
    function label(type: 'video' | 'audio') {
        const index = output.tracks.findIndex(track => track.type === type);
        if (index < 0) return 'None';
        const codec = codecs[index];
        if (!codec) return 'Unknown';
        if (/^mp4a\.(69|6b|40\.34)$/i.test(codec)) return 'MP3';
        return codecNames[codec.split('.')[0].toLowerCase()] ?? codec;
    }
    send({ type: 'codecs', video: label('video'), audio: label('audio') });
}

async function createClip(
    input: Input, format: Mp4OutputFormat, trim: { start: number; end: number },
    index: number, count: number, copy: boolean,
) {
    send({ type: 'part', part: index + 1, count, compatibility: copy });
    const target = new BufferTarget();
    const output = new Output({ format, target });
    const conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        // MP4 edit lists hide frames needed to decode a cut between keyframes.
        copy: copy ? { mode: 'preferred' } : false,
        trim,
        showWarnings: false,
    });
    if (!conversion.isValid || conversion.discardedTracks.length) {
        await conversion.cancel();
        const track = conversion.discardedTracks[0]?.track;
        const kind = track?.isAudioTrack() ? 'audio' : 'video';
        const codec = await track?.getCodec();
        const label = codec ? `${kind} (${codec})` : kind;
        throw new SplitError(`Could not save the ${label} track in MP4. Try a video with H.264 and AAC audio.`);
    }

    let lastUpdate = 0;
    conversion.onProgress = (fraction) => {
        const now = performance.now();
        if (now - lastUpdate < 100) return;
        lastUpdate = now;
        send({ type: 'progress', fraction: (index + fraction) / count });
    };
    // Cancellation rejects the MIME lookup too. Let the conversion determine whether to retry.
    void reportCodecs(output).catch(() => {});
    await conversion.execute();
    if (!target.buffer?.byteLength) throw new SplitError('The clip could not be created.');
    return new Blob([target.buffer], { type: format.mimeType });
}

worker.onmessage = async ({ data: { file, seconds } }: MessageEvent<SplitRequest>) => {
    const input = new Input({
        source: new BlobSource(file),
        formats: [MP4, QTFF, WEBM, MATROSKA],
    });

    try {
        if (!await input.canRead()) {
            throw new SplitError('Choose a readable MP4, MOV, WebM, or MKV video.');
        }
        const video = await input.getPrimaryVideoTrack();
        if (!video) throw new SplitError('This file has no video track.');

        const origin = Math.max(0, await video.getFirstTimestamp());
        const end = await video.computeDuration();
        const count = Math.ceil((end - origin) / seconds);
        if (!Number.isSafeInteger(count) || count < 1) {
            throw new SplitError('The video has no usable duration.');
        }

        const basename = file.name.replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_') || 'video';
        // A download can place the MP4 index at the end to avoid buffering media packets twice.
        const format = new Mp4OutputFormat({ fastStart: false });
        let copied = typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined';
        for (let index = 0; index < count; index++) {
            const part = index + 1;

            const trim = {
                start: origin + index * seconds,
                end: Math.min(origin + part * seconds, end),
            };
            let blob: Blob;
            try {
                blob = await createClip(input, format, trim, index, count, copied);
            } catch (error) {
                if (copied) throw error;
                // Some phone codecs pass capability checks but fail when encoding starts.
                copied = true;
                blob = await createClip(input, format, trim, index, count, copied);
            }

            const number = String(part).padStart(String(count).length, '0');
            const filename = `${basename}-part-${number}${format.fileExtension}`;
            send({ type: 'clip', part, filename, blob });
        }

        send({ type: 'done', count, copied });
    } catch (error) {
        console.error(error);
        send({
            type: 'error',
            message: error instanceof SplitError
                ? error.message
                : 'Could not split this video. Try another video or a shorter clip duration.',
        });
    } finally {
        input.dispose();
    }
};
