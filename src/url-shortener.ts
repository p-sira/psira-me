import { Clerk } from '@clerk/clerk-js';

interface Link {
    id: string;
    destination: string;
    name: string | null;
    expiresAt: number | null;
}

interface LinkPage {
    links: Link[];
    before: number | null;
}

const apiPath = '/api/short-links';
const get = <T extends HTMLElement>(id: string) => document.getElementById('shortener-' + id) as T;
const signIn = get<HTMLButtonElement>('sign-in');
const signOut = get<HTMLButtonElement>('sign-out');
const auth = get('auth');
const authStatus = get('auth-status');
const manager = get('manager');
const form = get<HTMLFormElement>('form');
const fields = form.querySelector('fieldset')!;
const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const destination = get<HTMLInputElement>('destination');
const name = get<HTMLInputElement>('name');
const id = get<HTMLInputElement>('id');
const permanent = get<HTMLInputElement>('permanent');
const generateQR = get<HTMLInputElement>('generate-qr');
const qrDialog = get<HTMLDialogElement>('qr-dialog');
const qrCanvas = get<HTMLCanvasElement>('qr-canvas');
const qrDownload = get<HTMLAnchorElement>('qr-download');
const cancel = get<HTMLButtonElement>('cancel');
const formStatus = get('form-status');
const status = get('action-status');
const list = get<HTMLUListElement>('list');
const more = get<HTMLButtonElement>('more');
const template = get<HTMLTemplateElement>('link-template');
const links = new Map<string, Link>();
const dateFormat = new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
let clerk: Clerk;
let editing: string | null = null;
let before: number | null = null;
let busy = false;

function shortURL(id: string) {
    return 'https://psira.me/go/' + id;
}

function expired(link: Link) {
    return link.expiresAt !== null && link.expiresAt <= Date.now();
}

function showAuthStatus(message: string) {
    auth.hidden = !message;
    authStatus.textContent = message;
}

async function showQRCode(link: Link) {
    if (expired(link)) {
        status.setAttribute('data-error', '');
        status.textContent = 'This short link has expired.';
        return;
    }

    try {
        const { drawQRCode } = await import('./lib/qr-code');
        const url = shortURL(link.id);
        drawQRCode(qrCanvas, url);
        qrDownload.href = qrCanvas.toDataURL('image/png');
        qrDownload.download = link.id + '-qr.png';
        get('qr-url').textContent = url;
        qrDialog.showModal();
    } catch {
        const message = 'Could not generate the QR code. Please try again.';
        status.textContent = status.textContent ? status.textContent + '. ' + message : message;
        status.setAttribute('data-error', '');
    }
}

async function api<T>(path = '', init: RequestInit = {}): Promise<T> {
    const token = await clerk.session?.getToken();
    if (!token) throw new Error('Sign in to manage short links.');
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    if (init.body) headers.set('Content-Type', 'application/json');

    const response = await fetch(apiPath + path, { ...init, headers, credentials: 'omit', cache: 'no-store' });
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403) {
        manager.hidden = true;
        list.replaceChildren();
        form.reset();
        links.clear();
        showAuthStatus(data?.error || 'Sign in with your Mahidol Google account.');
    }
    if (!response.ok || !data) throw new Error(data?.error || 'The shortener is temporarily unavailable.');
    return data;
}

function renderLinks() {
    const items = document.createDocumentFragment();
    for (const link of links.values()) {
        const item = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
        item.dataset.id = link.id;
        const title = item.querySelector<HTMLElement>('[data-name]')!;
        title.textContent = link.name;
        title.hidden = !link.name;
        const short = item.querySelector<HTMLAnchorElement>('[data-short]')!;
        short.textContent = shortURL(link.id);
        const isExpired = expired(link);
        if (!isExpired) short.href = shortURL(link.id);
        item.querySelector<HTMLElement>('[data-destination]')!.textContent = link.destination;
        const expiration = item.querySelector<HTMLElement>('[data-expiration]')!;
        expiration.toggleAttribute('data-expired', isExpired);
        expiration.textContent = link.expiresAt === null
            ? 'Permanent'
            : (isExpired ? 'Expired ' : 'Expires ') + dateFormat.format(link.expiresAt);
        for (const button of item.querySelectorAll<HTMLButtonElement>('button')) {
            button.setAttribute('aria-label', button.title + ' for ' + (link.name || link.id));
            button.hidden = isExpired && button.dataset.action !== 'delete';
        }
        items.append(item);
    }
    list.replaceChildren(items);
    get('empty').hidden = links.size > 0;
    more.hidden = before === null;
}

async function loadLinks(cursor: number | null) {
    const page = await api<LinkPage>(cursor === null ? '' : '?before=' + cursor);
    for (const link of page.links) links.set(link.id, link);
    before = page.before;
    renderLinks();
}

function setEditing(link?: Link) {
    editing = link?.id ?? null;
    form.reset();
    formStatus.textContent = '';
    get('custom-id').hidden = Boolean(link);
    get('qr-option').hidden = Boolean(link);
    cancel.hidden = !link;
    get('form-title').textContent = link ? 'Edit ' + link.id : 'Create a short link';
    submit.textContent = link ? 'Save changes' : 'Create link';
    if (link) {
        destination.value = link.destination;
        name.value = link.name ?? '';
        permanent.checked = link.expiresAt === null;
        destination.focus();
    }
}

async function run(action: () => Promise<void>, feedback = status) {
    if (busy) return;
    busy = true;
    fields.disabled = more.disabled = signOut.disabled = true;
    feedback.textContent = '';
    feedback.removeAttribute('data-error');
    try {
        await action();
    } catch (error) {
        feedback.setAttribute('data-error', '');
        feedback.textContent = error instanceof Error ? error.message : 'Please try again.';
    } finally {
        busy = false;
        fields.disabled = more.disabled = signOut.disabled = false;
    }
}

form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
        const target = editing;
        const createQRCode = !target && generateQR.checked;
        const link = await api<Link>(target ? '/' + target : '', {
            method: target ? 'PATCH' : 'POST',
            body: JSON.stringify({
                destination: destination.value,
                name: name.value,
                permanent: permanent.checked,
                ...(target ? {} : { id: id.value }),
            }),
        });
        if (target) {
            links.set(link.id, link);
        } else {
            const previous = [...links];
            links.clear();
            links.set(link.id, link);
            for (const [key, value] of previous) links.set(key, value);
        }
        setEditing();
        renderLinks();
        status.removeAttribute('data-error');
        status.textContent = (target ? 'Saved ' : 'Created ') + shortURL(link.id);
        get('list-title').focus();
        if (createQRCode) await showQRCode(link);
    }, formStatus);
});

cancel.addEventListener('click', () => {
    setEditing();
    destination.focus();
});

more.addEventListener('click', () => {
    void run(() => loadLinks(before));
});

list.addEventListener('click', event => {
    if (!(event.target instanceof Element) || busy) return;
    const button = event.target.closest<HTMLButtonElement>('button[data-action]');
    const link = links.get(button?.closest('li')?.dataset.id ?? '');
    if (!button || !link) return;

    switch (button.dataset.action) {
        case 'qr':
            void run(() => showQRCode(link));
            break;
        case 'copy':
            void run(async () => {
                await navigator.clipboard.writeText(shortURL(link.id));
                status.textContent = 'Copied ' + shortURL(link.id);
            });
            break;
        case 'edit':
            setEditing(link);
            break;
        case 'delete':
            if (!window.confirm('Delete ' + shortURL(link.id) + '?')) return;
            void run(async () => {
                await api('/' + link.id, { method: 'DELETE' });
                if (editing === link.id) setEditing();
                links.delete(link.id);
                renderLinks();
                status.textContent = 'Deleted ' + shortURL(link.id);
                get('list-title').focus();
            });
    }
});

async function initialize() {
    showAuthStatus('Checking sign-in…');
    try {
        const response = await fetch(apiPath + '/config', { credentials: 'omit', cache: 'no-store' });
        if (!response.ok) throw new Error();
        const { publishableKey } = await response.json();
        clerk = new Clerk(publishableKey);
        await clerk.load();

        const returnUrl = window.location.origin + window.location.pathname;
        const callbackUrl = new URL(returnUrl);
        callbackUrl.searchParams.set('google_callback', '1');
        const returningFromGoogle = new URLSearchParams(window.location.search).has('google_callback');
        if (returningFromGoogle && !clerk.session) {
            try {
                await clerk.handleRedirectCallback({
                    signInForceRedirectUrl: returnUrl,
                    signUpForceRedirectUrl: returnUrl,
                }, async () => {
                    if (!clerk.session) throw new Error('Google sign-in did not complete.');
                });
            } catch {
                // The signed-out screen lets the user retry an interrupted Google sign-in.
            }
        }
        if (returningFromGoogle) window.history.replaceState(null, '', returnUrl);

        const sessionId = clerk.session?.id;
        clerk.addListener(({ session }) => {
            if (session?.id !== sessionId) window.location.reload();
        });
        if (!clerk.session) {
            signIn.hidden = false;
            showAuthStatus((returningFromGoogle ? 'Sign-in did not complete. ' : '') +
                'Use your @student.mahidol.edu, @student.mahidol.ac.th, or @mahidol.ac.th Google account.');
            signIn.onclick = async () => {
                signIn.disabled = true;
                try {
                    if (!clerk.client) throw new Error('Clerk client unavailable.');
                    await clerk.client.signIn.authenticateWithRedirect({
                        strategy: 'oauth_google',
                        redirectUrl: callbackUrl.href,
                        redirectUrlComplete: returnUrl,
                    });
                } catch {
                    showAuthStatus('Could not open Google sign-in. Please try again.');
                    signIn.disabled = false;
                }
            };
            return;
        }

        signOut.hidden = false;
        signOut.onclick = async () => {
            signOut.disabled = true;
            try {
                await clerk.signOut({ redirectUrl: returnUrl });
            } catch {
                showAuthStatus('Could not sign out. Please try again.');
                signOut.disabled = false;
            }
        };
        showAuthStatus('Checking access…');
        await loadLinks(null);
        showAuthStatus('');
        manager.hidden = false;
    } catch (error) {
        showAuthStatus((error instanceof Error && error.message) || 'The shortener is temporarily unavailable.');
    }
}

void initialize();
