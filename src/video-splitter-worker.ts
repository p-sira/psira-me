/// <reference lib="webworker" />

/*! Mediabunny is licensed under MPL-2.0. Source: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz */
import {
    BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4,
    Mp4OutputFormat, Output, QTFF, WEBM,
} from 'mediabunny';

export type VideoRequest = { file: File } & (
    | { mode: 'split'; seconds: number }
    | { mode: 'trim'; start: number; end?: number }
    | { mode: 'compress'; bitrate: number }
);
export type SplitUpdate =
    | { type: 'part'; part: number; count: number; compatibility: boolean }
    | { type: 'codecs'; video: string; audio: string }
    | { type: 'progress'; fraction: number }
    | { type: 'clip'; filename: string; blob: Blob; label: string }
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
    input: Input, format: Mp4OutputFormat, trim: { start: number; end: number } | undefined,
    index: number, count: number, copy: boolean, edit?: { bitrate?: number },
) {
    send({ type: 'part', part: index + 1, count, compatibility: copy });
    const target = new BufferTarget();
    const output = new Output({ format, target });
    const conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        // MP4 edit lists hide frames needed to decode a cut between keyframes.
        copy: copy || edit?.bitrate !== undefined ? { mode: 'preferred' } : false,
        trim,
        video: edit ? { forceTranscode: true, bitrate: edit.bitrate } : undefined,
        showWarnings: false,
    });
    if (!conversion.isValid || conversion.discardedTracks.length) {
        await conversion.cancel();
        const track = conversion.discardedTracks[0]?.track;
        const kind = track?.isAudioTrack() ? 'audio' : 'video';
        const codec = await track?.getCodec();
        const label = codec ? `${kind} (${codec})` : kind;
        throw new SplitError(edit
            ? `This browser could not re-encode the ${label} track for MP4.`
            : `Could not save the ${label} track in MP4. Try a video with H.264 and AAC audio.`);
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

worker.onmessage = async ({ data }: MessageEvent<VideoRequest>) => {
    const { file, mode } = data;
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
        if (!Number.isFinite(end - origin) || end <= origin) {
            throw new SplitError('The video has no usable duration.');
        }

        const basename = file.name.replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_') || 'video';
        // A download can place the MP4 index at the end to avoid buffering media packets twice.
        const format = new Mp4OutputFormat({ fastStart: false });
        let copied = typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined';
        if (mode !== 'split') {
            if (copied) throw new SplitError('Trimming and compression require a browser with video encoding support.');
            const trim = mode === 'trim'
                ? { start: origin + data.start, end: data.end === undefined ? end : Math.min(end, origin + data.end) }
                : undefined;
            // Allow small rounding differences when users enter a duration to the nearest millisecond.
            if (mode === 'trim' && trim && (trim.start >= trim.end || (data.end !== undefined && origin + data.end > end + 0.001))) {
                throw new SplitError(`Choose a start and end within the video’s ${(end - origin).toFixed(3)} seconds.`);
            }
            const blob = await createClip(input, format, trim, 0, 1, false,
                mode === 'trim' ? {} : { bitrate: data.bitrate });
            const action = mode === 'trim' ? 'trimmed' : 'compressed';
            send({ type: 'clip', filename: `${basename}-${action}${format.fileExtension}`, blob, label: `Download ${action} video` });
            send({ type: 'done', count: 1, copied: false });
            return;
        }

        const { seconds } = data;
        const count = Math.ceil((end - origin) / seconds);
        if (!Number.isSafeInteger(count) || count < 1) {
            throw new SplitError('Choose a clip duration greater than zero.');
        }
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
            send({ type: 'clip', filename, blob, label: `Download clip ${part}` });
        }

        send({ type: 'done', count, copied });
    } catch (error) {
        console.error(error);
        send({
            type: 'error',
            message: error instanceof SplitError
                ? error.message
                : mode === 'split'
                    ? 'Could not split this video. Try another video or a shorter clip duration.'
                    : 'Could not re-encode this video. Try a different source file or browser.',
        });
    } finally {
        input.dispose();
    }
};
