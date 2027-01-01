import { fileSize } from './lib/file-size';
import type { VideoRequest, SplitUpdate } from './video-splitter-worker';

const form = document.querySelector<HTMLFormElement>('#video-splitter')!;
const fields = form.querySelector('fieldset')!;
const fileInput = form.querySelector<HTMLInputElement>('#splitter-file')!;
const operation = form.querySelector<HTMLSelectElement>('#video-operation')!;
const splitFields = form.querySelector<HTMLElement>('#video-split-fields')!;
const trimFields = form.querySelector<HTMLElement>('#video-trim-fields')!;
const compressFields = form.querySelector<HTMLElement>('#video-compress-fields')!;
const startInput = form.querySelector<HTMLInputElement>('#video-start')!;
const endInput = form.querySelector<HTMLInputElement>('#video-end')!;
const bitrate = form.querySelector<HTMLSelectElement>('#video-bitrate')!;
const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const durationInput = form.querySelector<HTMLInputElement>('#splitter-duration')!;
const status = form.querySelector<HTMLElement>('#splitter-status')!;
const progressPanel = form.querySelector<HTMLElement>('#splitter-progress')!;
const progress = progressPanel.querySelector('progress')!;
const processing = form.querySelector<HTMLElement>('#splitter-processing')!;
const cancel = progressPanel.querySelector('button')!;
const results = document.querySelector<HTMLElement>('#splitter-results')!;
const resultsTitle = results.querySelector('h2')!;
const clips = results.querySelector('ol')!;
const downloadTemplate = results.querySelector('template')!;
const downloadAll = results.querySelector<HTMLDetailsElement>('#splitter-download-all')!;
const downloadSummary = downloadAll.querySelector('summary')!;
const zipButton = results.querySelector<HTMLButtonElement>('#splitter-download-zip')!;
const separateButton = results.querySelector<HTMLButtonElement>('#splitter-download-separate')!;
const downloadStatus = results.querySelector<HTMLElement>('#splitter-download-status')!;
const stopDownloads = results.querySelector<HTMLButtonElement>('#splitter-stop-downloads')!;
const zipLink = results.querySelector<HTMLAnchorElement>('#splitter-zip-link')!;
const clipFiles: { blob: Blob; link: HTMLAnchorElement }[] = [];

function addClip(blob: Blob, filename: string, label: string) {
    const link = downloadTemplate.content.querySelector('a')!.cloneNode(true) as HTMLAnchorElement;
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.setAttribute('aria-label', `Download ${label}`);
    link.querySelector('span')!.textContent = label;
    const item = document.createElement('li');
    item.append(link);
    clips.append(item);
    clipFiles.push({ blob, link });
    results.hidden = false;
}

function closeDownloadMenu() {
    downloadAll.open = false;
    downloadSummary.focus();
}

separateButton.addEventListener('click', () => {
    closeDownloadMenu();
    fields.disabled = true;
    downloadAll.hidden = true;
    stopDownloads.hidden = false;
    let requested = 0;
    let timer: number;

    function finishDownloads() {
        window.clearTimeout(timer);
        stopDownloads.onclick = null;
        stopDownloads.hidden = true;
        downloadAll.hidden = false;
        fields.disabled = false;
        downloadStatus.textContent = `Requested ${requested} of ${clipFiles.length} downloads. Check your browser’s downloads for any missing clips.`;
    }

    function requestNext() {
        // Browsers can drop simultaneous downloads, especially while asking for permission.
        clipFiles[requested].link.click();
        requested++;
        if (requested === clipFiles.length) {
            finishDownloads();
            return;
        }
        downloadStatus.textContent = `Requesting download ${requested} of ${clipFiles.length}. Allow multiple downloads if prompted.`;
        timer = window.setTimeout(requestNext, 1000);
    }

    stopDownloads.onclick = finishDownloads;
    requestNext();
});

zipButton.addEventListener('click', async () => {
    closeDownloadMenu();
    if (zipLink.hasAttribute('href')) {
        zipLink.click();
        return;
    }

    fields.disabled = true;
    zipButton.disabled = true;
    separateButton.disabled = true;
    downloadStatus.textContent = 'Preparing ZIP…';
    try {
        const { downloadZip } = await import('./lib/download-zip');
        const entries = clipFiles.map(({ blob, link }) => ({ input: blob, name: link.download }));
        const archive = await downloadZip(entries).blob();
        zipLink.href = URL.createObjectURL(archive);
        zipLink.hidden = false;
        downloadStatus.textContent = '';
        zipLink.click();
    } catch (error) {
        downloadStatus.textContent = 'Could not create the ZIP. Try downloading the clips as separate files.';
        console.error(error);
    } finally {
        fields.disabled = false;
        zipButton.disabled = false;
        separateButton.disabled = false;
    }
});

const labels = { split: 'Split', trim: 'Trim', compress: 'Compress' };

function updateOperation() {
    const mode = operation.value;
    splitFields.hidden = durationInput.disabled = mode !== 'split';
    trimFields.hidden = startInput.disabled = endInput.disabled = mode !== 'trim';
    compressFields.hidden = bitrate.disabled = mode !== 'compress';
    submit.textContent = `${labels[mode as keyof typeof labels]} video`;
}

operation.addEventListener('change', updateOperation);
updateOperation();

form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (fields.disabled) return;

    const file = fileInput.files?.[0];
    if (!file) return;
    let request: VideoRequest;
    switch (operation.value) {
        case 'trim': {
            const start = startInput.valueAsNumber;
            const end = endInput.value ? endInput.valueAsNumber : undefined;
            if (!Number.isFinite(start) || start < 0 || (end !== undefined && (!Number.isFinite(end) || end <= start))) {
                status.textContent = 'Enter an end time after the start time, or leave the end blank.';
                endInput.focus();
                return;
            }
            request = { file, mode: 'trim', start, end };
            break;
        }
        case 'compress':
            request = { file, mode: 'compress', bitrate: Number(bitrate.value) };
            break;
        default: {
            const seconds = durationInput.valueAsNumber;
            if (!Number.isSafeInteger(seconds) || seconds < 1) {
                status.textContent = 'Enter a whole number of seconds greater than zero.';
                return;
            }
            request = { file, mode: 'split', seconds };
        }
    }

    let worker: Worker;
    try {
        worker = new Worker(form.dataset.worker!, { type: 'module' });
    } catch (error) {
        status.textContent = 'Could not start the video splitter in this browser.';
        console.error(error);
        return;
    }

    fields.disabled = true;
    for (const { link } of clipFiles) URL.revokeObjectURL(link.href);
    clipFiles.length = 0;
    clips.replaceChildren();
    downloadAll.hidden = true;
    downloadAll.open = false;
    downloadStatus.textContent = '';
    if (zipLink.hasAttribute('href')) URL.revokeObjectURL(zipLink.href);
    zipLink.removeAttribute('href');
    zipLink.hidden = true;
    const basename = file.name.replace(/\.[^.]+$/, '') || 'video';
    zipLink.download = `${basename}-clips.zip`;
    resultsTitle.textContent = request.mode === 'split' ? 'Download clips' : 'Download video';
    results.hidden = true;
    progress.removeAttribute('value');
    processing.textContent = '';
    progressPanel.hidden = false;
    status.textContent = 'Reading video…';

    const completedModes = new Set<string>();
    function finish(message: string) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        cancel.onclick = null;
        progressPanel.hidden = true;
        processing.textContent = Array.from(completedModes).join(' • ');
        fields.disabled = false;
        downloadAll.hidden = request.mode !== 'split' || clipFiles.length === 0;
        status.textContent = message;
    }

    cancel.onclick = () => finish('Video processing cancelled.');
    worker.onerror = () => finish('Could not start the video splitter in this browser.');
    let mode = '';
    worker.onmessage = ({ data }: MessageEvent<SplitUpdate>) => {
        switch (data.type) {
            case 'part':
                mode = data.compatibility ? 'Compatibility mode' : 'Standard mode';
                processing.textContent = `${mode} · Detecting codecs…`;
                status.textContent = request.mode === 'split'
                    ? `Splitting clip ${data.part} of ${data.count}…`
                    : request.mode === 'trim' ? 'Trimming video…' : 'Compressing video…';
                progress.value = (data.part - 1) / data.count;
                break;
            case 'codecs':
                processing.textContent = `${mode} · Video: ${data.video} · Audio: ${data.audio}`;
                break;
            case 'progress':
                progress.value = data.fraction;
                break;
            case 'clip':
                if (processing.textContent) completedModes.add(processing.textContent);
                addClip(data.blob, data.filename, data.label);
                break;
            case 'done': {
                if (request.mode !== 'split') {
                    if (request.mode === 'compress') {
                        const size = clipFiles[0].blob.size;
                        const sizes = `Original: ${fileSize(file.size)}. Compressed: ${fileSize(size)}.`;
                        finish(size >= file.size ? `${sizes} Try a lower bitrate for a smaller file.` : sizes);
                    } else {
                        finish('Your video is ready to download.');
                    }
                    break;
                }
                const ready = `${data.count} ${data.count === 1 ? 'clip is' : 'clips are'} ready to download.`;
                finish(data.copied
                    ? `${ready} Compatibility mode may include extra frames around each cut, including hidden frames before playback starts.`
                    : ready);
                break;
            }
            case 'error':
                finish(data.message);
                break;
        }
    };
    worker.postMessage(request);
});

if (!isSecureContext || typeof Worker === 'undefined') {
    status.textContent = 'Open this tool over HTTPS in a browser that supports web workers.';
} else {
    status.textContent = '';
    fields.disabled = false;
}
