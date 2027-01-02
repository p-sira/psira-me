import { createClerkClient } from '@clerk/backend';

const origin = 'https://psira.me';
const apiPath = '/api/short-links';
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const idAlphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
const allowedDomains = new Set(['student.mahidol.edu', 'student.mahidol.ac.th', 'mahidol.ac.th']);
const lifetime = 30 * 24 * 60 * 60 * 1000;
const pageSize = 50;
const linkColumns = 'id, destination, name, expires_at AS expiresAt';
const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

interface Env {
    LINKS: D1Database;
    CLERK_PUBLISHABLE_KEY: string;
    CLERK_SECRET_KEY: string;
}

interface Link {
    id: string;
    destination: string;
    name: string | null;
    expiresAt: number | null;
}

class RequestError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

function json(data: unknown, status = 200) {
    return Response.json(data, { status, headers: privateHeaders });
}

function validId(id: string) {
    return id.length <= 64 && slugPattern.test(id);
}

function randomId(length: number) {
    const bytes = new Uint8Array(length);
    // Discard the incomplete final group so every character is equally likely.
    const limit = 256 - 256 % idAlphabet.length;
    let id = '';
    while (id.length < length) {
        for (const byte of crypto.getRandomValues(bytes)) {
            if (byte >= limit) continue;
            id += idAlphabet[byte % idAlphabet.length];
            if (id.length === length) break;
        }
    }
    return id;
}

function methodNotAllowed(allow: string) {
    return new Response(null, { status: 405, headers: { ...privateHeaders, Allow: allow } });
}

async function ownerId(request: Request, env: Env) {
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
        throw new RequestError(401, 'Sign in to manage short links.');
    }

    const clerk = createClerkClient({
        publishableKey: env.CLERK_PUBLISHABLE_KEY,
        secretKey: env.CLERK_SECRET_KEY,
        telemetry: { disabled: true },
    });
    const state = await clerk.authenticateRequest(new Request(request.url, {
        headers: { Authorization: authorization },
    }), { authorizedParties: [origin], acceptsToken: 'session_token' });
    const auth = state.toAuth();
    if (!auth?.userId) {
        throw new RequestError(401, 'Sign in to manage short links.');
    }

    const user = await clerk.users.getUser(auth.userId);
    const primary = user.primaryEmailAddress;
    const email = primary?.emailAddress.toLowerCase();
    if (!user.banned && !user.locked && !user.deprovisioned &&
        primary?.verification?.status === 'verified' && email &&
        allowedDomains.has(email.slice(email.lastIndexOf('@') + 1)) &&
        user.externalAccounts.some(account => ['google', 'oauth_google'].includes(account.provider) &&
            account.verification?.status === 'verified' && account.emailAddress.toLowerCase() === email)) {
        return auth.userId;
    }
    throw new RequestError(403, 'Use a verified Mahidol Google account to manage short links.');
}

async function readFields(request: Request) {
    if (!request.body || request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
        throw new RequestError(415, 'Send the link as JSON.');
    }

    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let body = '';
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) {
            await reader.cancel();
            throw new RequestError(413, 'The link details are too long.');
        }
        body += decoder.decode(value, { stream: true });
    }

    let fields: { destination?: unknown; name?: unknown; permanent?: unknown; id?: unknown };
    try {
        fields = JSON.parse(body + decoder.decode());
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error();
    } catch {
        throw new RequestError(400, 'Enter valid link details.');
    }
    if ((fields.name !== undefined && (typeof fields.name !== 'string' || fields.name.length > 100)) ||
        (fields.permanent !== undefined && typeof fields.permanent !== 'boolean')) {
        throw new RequestError(400, 'Enter valid link details.');
    }

    const raw = typeof fields.destination === 'string' ? fields.destination.trim() : '';
    let destination: URL;
    try {
        if (raw.length > 2048 || !/^https?:\/\//i.test(raw) || /[\x00-\x20\x7f]/.test(raw)) throw new Error();
        destination = new URL(raw);
        if (destination.username || destination.password || destination.href.length > 2048) throw new Error();
    } catch {
        throw new RequestError(400, 'Enter an HTTP or HTTPS destination URL of up to 2,048 characters.');
    }
    if (destination.hostname === 'psira.me' && destination.pathname.startsWith('/go/')) {
        throw new RequestError(400, 'Choose the final destination instead of another psira.me short link.');
    }

    return { destination: destination.href, name: fields.name?.trim() || null, permanent: fields.permanent === true, id: fields.id };
}

async function createLink(request: Request, db: D1Database, owner: string) {
    const { destination, name, permanent, id } = await readFields(request);
    if (id !== undefined && id !== '' && (typeof id !== 'string' || !validId(id))) {
        throw new RequestError(400, 'Use up to 64 lowercase letters, digits, and single hyphens between words.');
    }

    const expiresAt = permanent ? null : Date.now() + lifetime;
    const insert = db.prepare(`
        INSERT INTO short_links (id, owner_id, destination, name, expires_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING ${linkColumns}
    `);
    for (let attempt = 0; attempt < 10; attempt++) {
        const slug = id || randomId(5 + Math.floor(attempt / 2));
        const link = await insert.bind(slug, owner, destination, name, expiresAt).first<Link>();
        if (link) return json(link, 201);
        if (id) throw new RequestError(409, 'That custom ID is already reserved. Choose another.');
    }
    throw new RequestError(503, 'Could not assign a short link. Please try again.');
}

async function manageLinks(request: Request, url: URL, env: Env, id?: string) {
    const { method } = request;
    if (id ? method !== 'PATCH' && method !== 'DELETE' : method !== 'GET' && method !== 'POST') {
        return methodNotAllowed(id ? 'PATCH, DELETE' : 'GET, POST');
    }

    const owner = await ownerId(request, env);
    const db = env.LINKS;
    if (!id) {
        if (method === 'POST') return createLink(request, db, owner);

        const cursor = url.searchParams.get('before');
        const before = cursor === null ? null : Number(cursor);
        if (before !== null && (!Number.isSafeInteger(before) || before < 1)) {
            throw new RequestError(400, 'Invalid link list cursor.');
        }
        const query = db.prepare(`
            SELECT rowid AS cursor, ${linkColumns} FROM short_links WHERE owner_id = ?
            ${before === null ? '' : 'AND rowid < ?'} ORDER BY rowid DESC LIMIT ${pageSize + 1}
        `);
        const { results } = await query.bind(owner, ...(before === null ? [] : [before]))
            .all<Link & { cursor: number }>();
        return json({
            links: results.slice(0, pageSize).map(({ cursor: _, ...link }) => link),
            before: results.length > pageSize ? results[pageSize - 1].cursor : null,
        });
    }

    if (method === 'DELETE') {
        // Reserve the ID so an old short link can never point to someone else's URL.
        const deleted = await db.prepare(`
            UPDATE short_links SET owner_id = NULL, destination = NULL, name = NULL, expires_at = NULL
            WHERE id = ? AND owner_id = ? RETURNING id
        `).bind(id, owner).first();
        if (deleted) return new Response(null, { status: 204, headers: privateHeaders });
    } else {
        const { destination, name, permanent } = await readFields(request);
        const now = Date.now();
        const link = await db.prepare(`
            UPDATE short_links SET destination = ?, name = ?, expires_at =
                CASE WHEN ? THEN NULL ELSE COALESCE(expires_at, ?) END
            WHERE id = ? AND owner_id = ? AND (expires_at IS NULL OR expires_at > ?)
            RETURNING ${linkColumns}
        `).bind(destination, name, Number(permanent), now + lifetime, id, owner, now).first<Link>();
        if (link) return json(link);
    }
    throw new RequestError(404, 'This link is unavailable.');
}

async function redirect(request: Request, id: string, db: D1Database) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');

    const link = validId(id) && await db.prepare(`
        SELECT destination FROM short_links
        WHERE id = ? AND destination IS NOT NULL AND (expires_at IS NULL OR expires_at > ?)
    `).bind(id, Date.now()).first<{ destination: string }>();
    if (!link) {
        return new Response(request.method === 'HEAD' ? null : 'This short link is unavailable.', {
            status: 404,
            headers: privateHeaders,
        });
    }
    return new Response(null, {
        status: 302,
        headers: { ...privateHeaders, Location: link.destination },
    });
}

export default {
    async fetch(request: Request, env: Env) {
        const url = new URL(request.url);
        try {
            if (url.pathname.startsWith('/go/') && url.pathname !== '/go/') {
                return await redirect(request, url.pathname.slice('/go/'.length).replace(/\/$/, ''), env.LINKS);
            }
            if (url.pathname === apiPath + '/config' && request.method === 'GET') {
                if (!env.CLERK_PUBLISHABLE_KEY) throw new RequestError(503, 'Sign-in is temporarily unavailable.');
                return json({ publishableKey: env.CLERK_PUBLISHABLE_KEY });
            }
            if (url.pathname === apiPath) return await manageLinks(request, url, env);
            if (url.pathname.startsWith(apiPath + '/')) {
                const id = url.pathname.slice(apiPath.length + 1);
                if (!validId(id)) throw new RequestError(404, 'This link is unavailable.');
                return await manageLinks(request, url, env, id);
            }
            return fetch(request);
        } catch (error) {
            if (error instanceof RequestError) return json({ error: error.message }, error.status);
            console.error('Shortener request failed', error instanceof Error ? error.name : 'Unknown error');
            return json({ error: 'The shortener is temporarily unavailable.' }, 503);
        }
    },
};
