/*! client-zip
 * Copyright 2020 David Junger
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import { downloadZip } from 'client-zip';
import type { SplitRequest, SplitUpdate } from './video-splitter-worker';

const form = document.querySelector<HTMLFormElement>('#video-splitter')!;
const fields = form.querySelector('fieldset')!;
const fileInput = form.querySelector<HTMLInputElement>('#splitter-file')!;
const durationInput = form.querySelector<HTMLInputElement>('#splitter-duration')!;
const status = form.querySelector<HTMLElement>('#splitter-status')!;
const progressPanel = form.querySelector<HTMLElement>('#splitter-progress')!;
const progress = progressPanel.querySelector('progress')!;
const processing = form.querySelector<HTMLElement>('#splitter-processing')!;
const cancel = progressPanel.querySelector('button')!;
const results = document.querySelector<HTMLElement>('#splitter-results')!;
const clips = results.querySelector('ol')!;
const downloadAll = results.querySelector<HTMLDetailsElement>('#splitter-download-all')!;
const downloadSummary = downloadAll.querySelector('summary')!;
const zipButton = results.querySelector<HTMLButtonElement>('#splitter-download-zip')!;
const separateButton = results.querySelector<HTMLButtonElement>('#splitter-download-separate')!;
const downloadStatus = results.querySelector<HTMLElement>('#splitter-download-status')!;
const stopDownloads = results.querySelector<HTMLButtonElement>('#splitter-stop-downloads')!;
const zipLink = results.querySelector<HTMLAnchorElement>('#splitter-zip-link')!;
const clipFiles: { blob: Blob; link: HTMLAnchorElement }[] = [];

function addClip(blob: Blob, filename: string, part: number) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.textContent = `Download clip ${part}`;
    link.className = 'block px-4 py-3 font-medium underline';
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

form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (fields.disabled) return;

    const file = fileInput.files?.[0];
    const seconds = durationInput.valueAsNumber;
    if (!file || !Number.isSafeInteger(seconds) || seconds < 1) {
        status.textContent = 'Choose a video and enter a whole number of seconds greater than zero.';
        return;
    }

    let worker: Worker;
    try {
        worker = new Worker(form.dataset.worker!);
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
        downloadAll.hidden = clipFiles.length === 0;
        status.textContent = message;
    }

    cancel.onclick = () => finish('Splitting cancelled.');
    worker.onerror = () => finish('Could not start the video splitter in this browser.');
    let mode = '';
    worker.onmessage = ({ data }: MessageEvent<SplitUpdate>) => {
        switch (data.type) {
            case 'part':
                mode = data.compatibility ? 'Compatibility mode' : 'Standard mode';
                processing.textContent = `${mode} · Detecting codecs…`;
                status.textContent = `Splitting clip ${data.part} of ${data.count}…`;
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
                addClip(data.blob, data.filename, data.part);
                break;
            case 'done': {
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
    worker.postMessage({ file, seconds } satisfies SplitRequest);
});

if (!isSecureContext || typeof Worker === 'undefined') {
    status.textContent = 'Open this tool over HTTPS in a browser that supports web workers.';
} else {
    status.textContent = '';
    fields.disabled = false;
}
