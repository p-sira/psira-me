export {};

const form = document.querySelector<HTMLFormElement>('#image-to-pdf')!;
const fields = form.querySelector('fieldset')!;
const input = form.querySelector<HTMLInputElement>('#pdf-images')!;
const list = form.querySelector('ol')!;
const orderHelp = form.querySelector<HTMLElement>('#pdf-page-order-help')!;
const template = form.querySelector('template')!;
const create = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const status = form.querySelector<HTMLElement>('#image-pdf-status')!;
const download = form.querySelector<HTMLAnchorElement>('#image-pdf-download')!;
const pages: { file: File; item: HTMLLIElement }[] = [];
let previewQueue = Promise.resolve();
let drag: {
    handle: HTMLElement;
    pointerId: number;
    from: number;
    to: number;
    target?: HTMLElement;
    startY: number;
    startScroll: number;
    y: number;
    frame?: number;
} | undefined;

function clearDownload() {
    if (download.hasAttribute('href')) URL.revokeObjectURL(download.href);
    download.removeAttribute('href');
    download.hidden = true;
}

function renderPages() {
    stopDrag();
    clearDownload();
    create.disabled = pages.length === 0;
    orderHelp.hidden = pages.length < 2;
    status.textContent = '';
    list.replaceChildren(...pages.map((page, index) => {
        const { file, item } = page;
        item.querySelector('[data-page-name]')!.textContent = `${index + 1}. ${file.name}`;
        const up = item.querySelector<HTMLButtonElement>('[data-action="up"]')!;
        const down = item.querySelector<HTMLButtonElement>('[data-action="down"]')!;
        const remove = item.querySelector<HTMLButtonElement>('[data-action="remove"]')!;
        up.disabled = index === 0;
        down.disabled = index === pages.length - 1;
        up.setAttribute('aria-label', `Move page ${index + 1} up`);
        down.setAttribute('aria-label', `Move page ${index + 1} down`);
        remove.setAttribute('aria-label', `Remove page ${index + 1}`);

        function moveWithButton(destination: number, direction: 'up' | 'down') {
            movePage(index, destination);
            const row = list.children[destination];
            row.querySelector<HTMLButtonElement>(`[data-action="${direction}"]:enabled, [data-action="remove"]`)?.focus();
        }

        up.onclick = () => moveWithButton(index - 1, 'up');
        down.onclick = () => moveWithButton(index + 1, 'down');
        remove.onclick = () => {
            pages.splice(index, 1);
            renderPages();
            const next = list.children[Math.min(index, pages.length - 1)]?.querySelector<HTMLButtonElement>('[data-action="remove"]');
            (next ?? input).focus();
            status.textContent = `Removed ${file.name}.`;
        };
        return item;
    }));
}

function movePage(from: number, to: number) {
    if (from === to) return;
    const [page] = pages.splice(from, 1);
    pages.splice(to, 0, page);
    renderPages();
    status.textContent = `Moved ${page.file.name} to page ${to + 1}.`;
}

function stopDrag() {
    if (!drag) return;
    const { handle, pointerId, target, frame } = drag;
    drag = undefined;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    handle.removeAttribute('data-dragging');
    handle.style.removeProperty('translate');
    target?.removeAttribute('data-drop');
    if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId);
}

function dropIndex(from: number, y: number) {
    let first = 0;
    let last = pages.length - 1;
    while (first < last) {
        const middle = Math.floor((first + last) / 2);
        const { item } = pages[middle < from ? middle : middle + 1];
        const { top, height } = item.getBoundingClientRect();
        if (y < top + height / 2) last = middle;
        else first = middle + 1;
    }
    return first;
}

function trackDrag() {
    if (!drag) return;
    const { y, from, handle, startY, startScroll } = drag;
    const topEdge = 96;
    const bottomEdge = window.innerHeight - 64;
    const scrollBy = Math.max(-16, Math.min(16, (Math.max(0, y - bottomEdge) - Math.max(0, topEdge - y)) / 4));
    if (scrollBy !== 0) window.scrollBy(0, scrollBy);

    const to = dropIndex(from, y);
    if (to !== drag.to) {
        drag.target?.removeAttribute('data-drop');
        drag.target = to === from ? undefined : pages[to].item;
        drag.target?.setAttribute('data-drop', to < from ? 'before' : 'after');
        drag.to = to;
    }
    handle.style.translate = `0 ${y - startY + window.scrollY - startScroll}px`;
    drag.frame = window.requestAnimationFrame(trackDrag);
}

list.addEventListener('pointerdown', (event) => {
    if (drag || fields.disabled || pages.length < 2 || !event.isPrimary || event.button !== 0) return;
    const handle = (event.target as Element).closest<HTMLElement>('[data-page-thumbnail]');
    if (!handle) return;
    const from = pages.findIndex(({ item }) => item === handle.closest('li'));
    drag = {
        handle, pointerId: event.pointerId, from, to: from, startScroll: window.scrollY,
        startY: event.clientY, y: event.clientY,
    };
    list.setPointerCapture(event.pointerId);
});

list.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.y = event.clientY;
    if (drag.frame !== undefined || Math.abs(drag.y - drag.startY) < 5) return;
    drag.handle.setAttribute('data-dragging', '');
    trackDrag();
});

list.addEventListener('pointerup', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { from, frame } = drag;
    const to = frame === undefined ? from : dropIndex(from, event.clientY);
    stopDrag();
    movePage(from, to);
});

for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    list.addEventListener(type, (event) => {
        if (event.pointerId === drag?.pointerId) stopDrag();
    });
}

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) stopDrag();
});

async function drawImage(file: File, canvas: HTMLCanvasElement, maxDimension: number) {
    const image = await createImageBitmap(file);
    try {
        const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('Canvas is unavailable.');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
    } finally {
        image.close();
    }
}

async function encodeImage(file: File): Promise<ArrayBuffer> {
    const canvas = document.createElement('canvas');
    try {
        // Bound canvas memory while keeping enough detail for an A4 page.
        await drawImage(file, canvas, 2400);
        const jpeg = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error('Could not encode the image.'));
            }, 'image/jpeg', 0.92);
        });
        return await jpeg.arrayBuffer();
    } finally {
        canvas.width = canvas.height = 1;
    }
}

input.addEventListener('change', () => {
    if (!input.files?.length) return;
    for (const file of input.files) {
        const item = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
        pages.push({ file, item });
        // Decode one thumbnail at a time and keep only its small canvas.
        previewQueue = previewQueue.then(async () => {
            if (!item.isConnected) return;
            const canvas = item.querySelector('canvas')!;
            const message = item.querySelector<HTMLElement>('[data-preview-status]')!;
            try {
                await drawImage(file, canvas, 128);
                message.hidden = true;
                canvas.hidden = false;
            } catch {
                message.textContent = 'No preview';
            }
        });
    }
    input.value = '';
    renderPages();
    status.textContent = `${pages.length} ${pages.length === 1 ? 'image' : 'images'} selected.`;
});

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fields.disabled || !pages.length) return;

    stopDrag();
    clearDownload();
    fields.disabled = true;
    status.textContent = 'Preparing PDF…';
    try {
        const { PDFDocument, PageSizes } = await import('./lib/pdf-engine');
        const pdf = await PDFDocument.create();
        for (const [index, { file }] of pages.entries()) {
            status.textContent = `Adding page ${index + 1} of ${pages.length}…`;
            let encoded: ArrayBuffer;
            try {
                encoded = await encodeImage(file);
            } catch {
                status.textContent = `Could not read “${file.name}” on page ${index + 1}. Remove it or choose a JPEG or PNG.`;
                return;
            }
            const image = await pdf.embedJpg(encoded);
            const [short, long] = PageSizes.A4;
            const [width, height] = image.width > image.height ? [long, short] : [short, long];
            const page = pdf.addPage([width, height]);
            const margin = 24;
            const size = image.scaleToFit(width - 2 * margin, height - 2 * margin);
            page.drawImage(image, {
                ...size,
                x: (width - size.width) / 2,
                y: (height - size.height) / 2,
            });
        }

        status.textContent = 'Preparing PDF…';
        const bytes = await pdf.save();
        download.href = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'application/pdf' }));
        download.hidden = false;
        status.textContent = `PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.`;
    } catch (error) {
        status.textContent = 'Could not create the PDF. Try again with fewer or smaller images.';
        console.error(error);
    } finally {
        fields.disabled = false;
    }
});

fields.disabled = false;
status.textContent = '';
