import type { PDFDocument, PDFPage } from 'pdf-lib';

const form = document.querySelector<HTMLFormElement>('#pdf-pages')!;
const fields = form.querySelector('fieldset')!;
const input = form.querySelector<HTMLInputElement>('#pdf-sources')!;
const list = form.querySelector('ol')!;
const options = form.querySelector<HTMLElement>('#pdf-export-options')!;
const range = form.querySelector<HTMLInputElement>('#pdf-range')!;
const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const template = form.querySelector('template')!;
const status = form.querySelector<HTMLElement>('[role="status"]')!;
const download = form.querySelector<HTMLAnchorElement>('a[download]')!;

type Page = { source: PDFDocument; name: string; index: number; rotation: number };
const pages: Page[] = [];

function clearDownload() {
    if (download.hasAttribute('href')) URL.revokeObjectURL(download.href);
    download.removeAttribute('href');
    download.hidden = true;
    status.textContent = '';
}

function renderPages() {
    clearDownload();
    options.hidden = submit.disabled = pages.length === 0;
    list.replaceChildren();
    for (const [index, page] of pages.entries()) {
        const item = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
        const name = item.querySelector('[data-page-name]')!;
        const rotation = page.rotation ? ` · +${page.rotation}°` : '';
        name.textContent = `${index + 1}. ${page.name} · Page ${page.index + 1}${rotation}`;
        const up = item.querySelector<HTMLButtonElement>('[data-action="up"]')!;
        const down = item.querySelector<HTMLButtonElement>('[data-action="down"]')!;
        const rotate = item.querySelector<HTMLButtonElement>('[data-action="rotate"]')!;
        const remove = item.querySelector<HTMLButtonElement>('[data-action="remove"]')!;
        up.disabled = index === 0;
        down.disabled = index === pages.length - 1;
        up.setAttribute('aria-label', `Move page ${index + 1} up`);
        down.setAttribute('aria-label', `Move page ${index + 1} down`);
        rotate.setAttribute('aria-label', `Rotate page ${index + 1} clockwise by 90 degrees`);
        remove.setAttribute('aria-label', `Remove page ${index + 1}`);

        function refresh(focusIndex: number, selector: string, message: string) {
            renderPages();
            const next = list.children[focusIndex]?.querySelector<HTMLButtonElement>(selector);
            (next ?? input).focus();
            status.textContent = message;
        }

        function move(to: number, direction: 'up' | 'down') {
            pages.splice(index, 1);
            pages.splice(to, 0, page);
            refresh(to, `[data-action="${direction}"]:enabled, [data-action="rotate"]`, `Moved page ${index + 1} to position ${to + 1}.`);
        }

        up.onclick = () => move(index - 1, 'up');
        down.onclick = () => move(index + 1, 'down');
        rotate.onclick = () => {
            page.rotation = (page.rotation + 90) % 360;
            refresh(index, '[data-action="rotate"]', `Page ${index + 1} rotated ${page.rotation}° from the original.`);
        };
        remove.onclick = () => {
            pages.splice(index, 1);
            refresh(Math.min(index, pages.length - 1), '[data-action="remove"]', `Removed page ${index + 1}.`);
        };
        list.append(item);
    }
}

function selectedPages(value: string) {
    if (!value.trim()) return pages;
    const selected = new Set<Page>();
    for (const entry of value.split(',')) {
        const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(entry.trim());
        if (!match) return null;
        const first = Number(match[1]);
        const last = Number(match[2] ?? match[1]);
        if (first < 1 || last < first || last > pages.length) return null;
        for (let number = first; number <= last; number++) {
            selected.add(pages[number - 1]);
        }
    }
    return Array.from(selected);
}

input.addEventListener('change', async () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    clearDownload();
    fields.disabled = true;
    status.textContent = 'Reading PDFs…';

    const failed: string[] = [];
    let count = 0;
    try {
        const { PDFDocument } = await import('./lib/pdf-engine');
        for (const file of files) {
            try {
                const source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
                const indices = source.getPageIndices();
                if (!indices.length) throw new Error('This PDF has no pages.');
                for (const index of indices) pages.push({ source, index, name: file.name, rotation: 0 });
                count += indices.length;
            } catch {
                failed.push(file.name);
            }
        }
        renderPages();
        status.textContent = count ? `Added ${count} ${count === 1 ? 'page' : 'pages'}.` : '';
        if (failed.length) {
            status.append(` Could not open: ${failed.join(', ')}. Choose readable PDFs without password protection.`);
        }
    } catch (error) {
        console.error(error);
        status.textContent = 'Could not load the PDF editor. Reload the page and try again.';
    } finally {
        fields.disabled = false;
    }
});

range.addEventListener('input', clearDownload);
form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fields.disabled || !pages.length) return;
    clearDownload();
    const selected = selectedPages(range.value);
    if (!selected) {
        status.textContent = `Enter page numbers from 1 to ${pages.length} or leave the range blank to export all pages.`;
        range.focus();
        return;
    }

    fields.disabled = true;
    status.textContent = 'Creating PDF…';
    try {
        const { degrees, PDFDocument } = await import('./lib/pdf-engine');
        const output = await PDFDocument.create();
        const groups = new Map<PDFDocument, Page[]>();
        for (const page of selected) {
            const group = groups.get(page.source) ?? [];
            group.push(page);
            groups.set(page.source, group);
        }
        const copies = new Map<Page, PDFPage>();
        for (const [source, group] of groups) {
            const copied = await output.copyPages(source, group.map(page => page.index));
            group.forEach((page, index) => copies.set(page, copied[index]));
        }
        for (const page of selected) {
            const copy = copies.get(page)!;
            copy.setRotation(degrees((copy.getRotation().angle + page.rotation) % 360));
            output.addPage(copy);
        }

        const bytes = await output.save();
        download.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
        download.hidden = false;
        status.textContent = `PDF ready with ${selected.length} ${selected.length === 1 ? 'page' : 'pages'}.`;
    } catch (error) {
        console.error(error);
        status.textContent = 'Could not create the PDF. Try exporting fewer pages.';
    } finally {
        fields.disabled = false;
    }
});

status.textContent = '';
fields.disabled = false;
