/*! QR Code Generator for JavaScript
 * Copyright (c) 2009 Kazuhiko Arase
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import qrcode from 'qrcode-generator';

const form = document.querySelector<HTMLFormElement>('#qr-code')!;
const fields = form.querySelector('fieldset')!;
const input = form.querySelector('textarea')!;
const status = form.querySelector<HTMLElement>('[role="status"]')!;
const result = document.querySelector<HTMLElement>('#qr-result')!;
const canvas = result.querySelector('canvas')!;
const download = result.querySelector('a')!;
const encoder = new TextEncoder();
qrcode.stringToBytes = (text) => Array.from(encoder.encode(text));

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
        const code = qrcode(0, 'M');
        code.addData(text);
        code.make();
        const moduleSize = 8;
        const margin = 4 * moduleSize;
        const size = code.getModuleCount();
        canvas.width = canvas.height = size * moduleSize + 2 * margin;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not open a drawing canvas.');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#000';
        for (let row = 0; row < size; row++) {
            for (let col = 0; col < size; col++) {
                if (code.isDark(row, col)) {
                    context.fillRect(margin + col * moduleSize, margin + row * moduleSize, moduleSize, moduleSize);
                }
            }
        }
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
