import { drawQRCode } from './lib/qr-code';

const form = document.querySelector<HTMLFormElement>('#qr-code')!;
const fields = form.querySelector('fieldset')!;
const input = form.querySelector('textarea')!;
const status = form.querySelector<HTMLElement>('[role="status"]')!;
const result = document.querySelector<HTMLElement>('#qr-result')!;
const canvas = result.querySelector('canvas')!;
const download = result.querySelector('a')!;
const encoder = new TextEncoder();

input.addEventListener('input', () => {
    result.hidden = true;
    status.textContent = '';
});

form.addEventListener('submit', event => {
    event.preventDefault();
    result.hidden = true;
    const text = input.value;
    if (!text.trim()) {
        status.textContent = 'Enter a link or text.';
        return;
    }
    if (encoder.encode(text).length > 2331) {
        status.textContent = 'This text is too long for a QR code. Try a shorter link or message.';
        return;
    }

    try {
        drawQRCode(canvas, text);
        download.href = canvas.toDataURL('image/png');
        result.hidden = false;
        status.textContent = 'QR code ready.';
    } catch (error) {
        console.error(error);
        status.textContent = 'Could not generate a QR code. Try shortening the text.';
    }
});

status.textContent = '';
fields.disabled = false;
