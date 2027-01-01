import { fileSize } from './lib/file-size';

const form = document.querySelector<HTMLFormElement>('#image-converter')!;
const fields = form.querySelector('fieldset')!;
const input = form.querySelector<HTMLInputElement>('#convert-images')!;
const format = form.querySelector<HTMLSelectElement>('#convert-format')!;
const quality = form.querySelector<HTMLInputElement>('#convert-quality')!;
const qualityRow = form.querySelector<HTMLElement>('#convert-quality-row')!;
const maxWidth = form.querySelector<HTMLInputElement>('#convert-width')!;
const maxHeight = form.querySelector<HTMLInputElement>('#convert-height')!;
const status = form.querySelector<HTMLElement>('[role="status"]')!;
const results = document.querySelector<HTMLElement>('#convert-results')!;
const list = results.querySelector('ul')!;
const zipButton = results.querySelector('button')!;
const downloadTemplate = results.querySelector('template')!;
const files: { input: Blob; name: string }[] = [];
const urls: string[] = [];
let archiveUrl: string | undefined;

const extensions = new Map([
    ['image/webp', 'webp'],
    ['image/jpeg', 'jpg'],
    ['image/png', 'png'],
]);

function clearResults() {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
    archiveUrl = undefined;
    files.length = 0;
    list.replaceChildren();
    results.hidden = true;
    zipButton.hidden = true;
    status.textContent = '';
}

function updateQuality() {
    qualityRow.hidden = format.value === 'image/png';
    quality.disabled = qualityRow.hidden;
}

async function convert(file: File, mime: string, width: number, height: number) {
    const image = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    try {
        const scale = Math.min(1, width / image.width, height / image.height);
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not open a drawing canvas.');
        if (mime === 'image/jpeg') {
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality.valueAsNumber / 100));
        if (!blob) throw new Error('Could not encode this image.');
        if (blob.type !== mime) throw new Error('This browser cannot export the selected format.');
        return { blob, dimensions: `${canvas.width} × ${canvas.height}` };
    } finally {
        image.close();
        canvas.width = canvas.height = 0;
    }
}

form.addEventListener('input', clearResults);
format.addEventListener('change', updateQuality);
form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fields.disabled || !input.files?.length) return;

    const sources = Array.from(input.files);
    const mime = format.value;
    const extension = extensions.get(mime);
    if (!extension) return;

    clearResults();
    fields.disabled = true;
    const names = new Set<string>();
    try {
        for (const [index, file] of sources.entries()) {
            status.textContent = `Converting image ${index + 1} of ${sources.length}…`;
            const item = document.createElement('li');
            item.className = 'px-4 py-3 text-sm [overflow-wrap:anywhere]';
            try {
                const width = maxWidth.value ? maxWidth.valueAsNumber : Infinity;
                const height = maxHeight.value ? maxHeight.valueAsNumber : Infinity;
                const { blob, dimensions } = await convert(file, mime, width, height);
                const basename = file.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'image';
                let name = `${basename}.${extension}`;
                for (let suffix = 2; names.has(name.toLowerCase()); suffix++) {
                    name = `${basename}-${suffix}.${extension}`;
                }
                names.add(name.toLowerCase());
                const link = downloadTemplate.content.querySelector('a')!.cloneNode(true) as HTMLAnchorElement;
                link.href = URL.createObjectURL(blob);
                link.download = name;
                link.setAttribute('aria-label', `Download ${name}`);
                link.querySelector('span')!.textContent = name;
                urls.push(link.href);
                files.push({ name, input: blob });
                const details = document.createElement('p');
                details.className = 'mt-1 text-secondary';
                details.textContent = `${dimensions} px · ${fileSize(file.size)} → ${fileSize(blob.size)}`;
                item.append(link, details);
            } catch (error) {
                const message = error instanceof Error && error.message === 'This browser cannot export the selected format.'
                    ? error.message : 'Could not read or convert this image.';
                item.textContent = `${file.name} · ${message}`;
            }
            list.append(item);
            results.hidden = false;
        }
        status.textContent = `${files.length} of ${sources.length} images converted.`;
        zipButton.hidden = files.length < 2;
    } finally {
        fields.disabled = false;
    }
});

zipButton.addEventListener('click', async () => {
    fields.disabled = zipButton.disabled = true;
    status.textContent = 'Preparing ZIP…';
    try {
        if (!archiveUrl) {
            const { downloadZip } = await import('./lib/download-zip');
            archiveUrl = URL.createObjectURL(await downloadZip(files).blob());
            urls.push(archiveUrl);
        }
        const link = document.createElement('a');
        link.href = archiveUrl;
        link.download = 'converted-images.zip';
        link.click();
        status.textContent = '';
    } catch {
        status.textContent = 'Could not create a ZIP. Individual downloads are available below.';
    } finally {
        fields.disabled = zipButton.disabled = false;
    }
});

if (typeof createImageBitmap === 'function') {
    status.textContent = '';
    fields.disabled = false;
} else {
    status.textContent = 'This browser does not support local image decoding.';
}
