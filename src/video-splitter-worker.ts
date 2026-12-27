/// <reference lib="webworker" />

/*! Mediabunny is licensed under MPL-2.0. Source: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz */
import {
    BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4,
    Mp4OutputFormat, Output, QTFF, WEBM,
} from 'mediabunny';

export type SplitRequest = { file: File; seconds: number };
export type SplitUpdate =
    | { type: 'part'; part: number; count: number }
    | { type: 'progress'; fraction: number }
    | { type: 'clip'; part: number; filename: string; blob: Blob }
    | { type: 'done'; count: number }
    | { type: 'error'; message: string };

const worker = self as unknown as DedicatedWorkerGlobalScope;
const send = (update: SplitUpdate) => worker.postMessage(update);

class SplitError extends Error {}

worker.onmessage = async ({ data: { file, seconds } }: MessageEvent<SplitRequest>) => {
    if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
        send({ type: 'error', message: 'Video splitting requires a browser with WebCodecs support.' });
        return;
    }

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
        for (let index = 0; index < count; index++) {
            const part = index + 1;
            send({ type: 'part', part, count });

            const target = new BufferTarget();
            const output = new Output({ format, target });
            const conversion = await Conversion.init({
                input,
                output,
                tracks: 'primary',
                // Re-encode so clip boundaries do not depend on source keyframe placement.
                copy: false,
                trim: {
                    start: origin + index * seconds,
                    end: Math.min(origin + part * seconds, end),
                },
                showWarnings: false,
            });
            if (!conversion.isValid || conversion.discardedTracks.length) {
                throw new SplitError('This browser cannot convert the video or its audio codec. Try another browser or video.');
            }

            let lastUpdate = 0;
            conversion.onProgress = (fraction) => {
                const now = performance.now();
                if (now - lastUpdate < 100) return;
                lastUpdate = now;
                send({ type: 'progress', fraction: (index + fraction) / count });
            };
            await conversion.execute();
            if (!target.buffer?.byteLength) throw new SplitError('The clip could not be created.');

            const number = String(part).padStart(String(count).length, '0');
            const filename = `${basename}-part-${number}${format.fileExtension}`;
            const blob = new Blob([target.buffer], { type: format.mimeType });
            send({ type: 'clip', part, filename, blob });
        }

        send({ type: 'done', count });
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
