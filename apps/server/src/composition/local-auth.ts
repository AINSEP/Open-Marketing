import { signInStyles } from '../themes/sign-in.js';
import { matchesRoute } from '../inbound/route-match.js';
/** Local-only owner bootstrap. Persistent credentials are one private file, not a session store. */
import { constants } from 'node:fs';
import type * as filesystem from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { failedWithCause, type ApproverRef, type AppError, type ClockPort, type IdPort, type Outcome } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';

/** Native filesystem ABI, supplied by executable composition or a temporary-file test. */
export type LocalFilesystem = Pick<typeof filesystem, 'open' | 'mkdir' | 'chmod' | 'realpath'>;
const tokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
const credentialsSchema = z.strictObject({ token: tokenSchema, ownerId: z.uuid(), workspaceId: z.uuid() });
/** Owner scope and token stay server-side; neither is derived from request payloads. */
export type LocalCredentials = z.infer<typeof credentialsSchema>;
/** Nonsecret, domain-separated references to the existing private installation credentials.
 * @returns Stable device/token references across restart; credential rotation changes both.
 * @complexity O(1), fixed-size private credentials; no I/O or token exposure. */
export function localApprover(required: { credentials: LocalCredentials }): ApproverRef {
    const encoded = JSON.stringify(credentialsSchema.parse(required.credentials));
    return { kind: 'local_token', ownerId: required.credentials.ownerId,
        deviceId: createHash('sha256').update('io.github.ainsep.openmarketing.approver.device.v1\0').update(encoded).digest('hex'),
        tokenId: createHash('sha256').update('io.github.ainsep.openmarketing.approver.token.v1\0').update(encoded).digest('hex') };
}
const originSchema = z.url().max(2048).refine(value => {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) > 0
        && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
});
const endpointSchema = z.strictObject({ serverUrl: originSchema });

/** Stable app-boundary failure; diagnostics never echo files, credentials or request bodies. */
export function localFailure<T>(required: { code?: AppError['code']; message: string }): Outcome<T> {
    return { ok: false, error: { code: required.code ?? 'unavailable', message: required.message, retryable: false } };
}

/** Windows has no POSIX mode bits: Node reports 0666 and chmod only toggles read-only. There, the
 * per-user state root's ACL keeps the file private, so only POSIX platforms check for exactly 0600. */
export function privateModeHolds(required: { mode: number; platform: NodeJS.Platform }): boolean {
    return required.platform === 'win32' || (required.mode & 0o777) === 0o600;
}

/** Read at most maxBytes+1 bytes, rejecting symlinks and non-files before buffering.
 * Private files must have exactly 0600 permissions where POSIX modes exist. Native failures are mapped by the caller.
 * @complexity O(b) time/space for b <= maxBytes+1; one open/read/close.
 */
export async function readLocalFile(
    required: { fs: LocalFilesystem; path: string; maxBytes: number; private?: true },
    optional: { platform?: NodeJS.Platform } = {},
): Promise<Buffer> {
    const file = await required.fs.open(required.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > required.maxBytes) throw new RangeError('Invalid local file size or type');
        if (required.private && !privateModeHolds({ mode: stat.mode, platform: optional.platform ?? process.platform }))
            throw new RangeError('Local credential file must be 0600');
        const buffer = Buffer.alloc(stat.size + 1);
        let total = 0;
        while (total < buffer.length) {
            const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
            if (bytesRead === 0) break;
            total += bytesRead;
        }
        if (total > stat.size) throw new RangeError('Local file changed while reading');
        return buffer.subarray(0, total);
    } finally { await file.close(); }
}

/** Write private server-owned metadata, refusing symlink destinations. Exclusive creation is atomic.
 * @complexity O(text bytes), bounded by the fixed credential/endpoint schemas at callers.
 */
async function writePrivateFile(required: { fs: LocalFilesystem; path: string; text: string; exclusive?: true }): Promise<void> {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW
        | (required.exclusive ? constants.O_EXCL : constants.O_TRUNC);
    const file = await required.fs.open(required.path, flags, 0o600);
    try {
        await file.chmod(0o600);
        await file.writeFile(required.text, 'utf8');
    } finally { await file.close(); }
}

/** Provision once per state root; an existing invalid file fails closed instead of rotating authority.
 * @example await provisionLocalOwner({ fs, stateRoot, ids, randomToken });
 * @returns Persistent UUID scope and random owner token, or a stable I/O/validation failure.
 * @complexity O(1), at most 4096 credential bytes and one exclusive creation.
 */
export async function provisionLocalOwner(required: {
    fs: LocalFilesystem; stateRoot: string; ids: IdPort; randomToken: (required: Record<string, never>) => string;
}): Promise<Outcome<LocalCredentials>> {
    try {
        await required.fs.mkdir(required.stateRoot, { recursive: true, mode: 0o700 });
        await required.fs.chmod(required.stateRoot, 0o700);
        const path = join(required.stateRoot, 'owner.json');
        await createOwnerFile({ ...required, path });
        return await readLocalOwner({ fs: required.fs, stateRoot: required.stateRoot });
    } catch { return localFailure({ message: 'Could not provision private local owner credentials' }); }
}

/** Exclusive creation tolerates only an existing owner file; invalid existing authority is read separately. */
async function createOwnerFile(required: { fs: LocalFilesystem; path: string; ids: IdPort; randomToken: (required: Record<string, never>) => string }): Promise<void> {
    try {
        const credentials = credentialsSchema.parse({ token: required.randomToken({}), ownerId: required.ids.next({}), workspaceId: required.ids.next({}) });
        await writePrivateFile({ fs: required.fs, path: required.path, text: JSON.stringify(credentials), exclusive: true });
    } catch (error) {
        if (!z.object({ code: z.literal('EEXIST') }).safeParse(error).success) throw error;
    }
}

/** CLI and server share this bounded credential reader; it never provisions or changes credentials.
 * @returns A validated owner scope/token or an unavailable outcome. @complexity O(1), <=4096 bytes.
 */
export async function readLocalOwner(required: { fs: LocalFilesystem; stateRoot: string }): Promise<Outcome<LocalCredentials>> {
    try {
        const bytes = await readLocalFile({ fs: required.fs, path: join(required.stateRoot, 'owner.json'), maxBytes: 4096, private: true });
        return { ok: true, value: credentialsSchema.parse(JSON.parse(bytes.toString('utf8'))) };
    } catch { return localFailure({ message: 'Local owner credentials are missing, invalid, or not private (0600)' }); }
}

/** Publish the actual ephemeral port for the local CLI; contains no credential or bootstrap token.
 * Native errors propagate to boot cleanup; stale endpoints simply fail the CLI HTTP request.
 */
export async function writeLocalEndpoint(required: { fs: LocalFilesystem; stateRoot: string; serverUrl: string }): Promise<void> {
    const endpoint = endpointSchema.parse({ serverUrl: required.serverUrl });
    await writePrivateFile({ fs: required.fs, path: join(required.stateRoot, 'server.json'), text: JSON.stringify(endpoint) });
}

/** Read discovery metadata when OM_SERVER_URL is absent; never use it for remote authentication.
 * @returns A validated loopback origin or an unavailable failure. @complexity O(1), <=4096 bytes.
 */
export async function readLocalEndpoint(required: { fs: LocalFilesystem; stateRoot: string }): Promise<Outcome<string>> {
    try {
        const bytes = await readLocalFile({ fs: required.fs, path: join(required.stateRoot, 'server.json'), maxBytes: 4096, private: true });
        return { ok: true, value: endpointSchema.parse(JSON.parse(bytes.toString('utf8'))).serverUrl };
    } catch (error) {
        const outcome = localFailure<string>({ message: 'Local server discovery is unavailable. Start the local server or set its URL.' });
        return failedWithCause({ outcome, error });
    }
}

/** Share one default state-root decision between launchers. Boot validates the resolved absolute path. */
export function localStateRoot(required: { env: Readonly<Record<string, string | undefined>>; home: string }): string {
    return required.env.OM_STATE_ROOT ?? join(required.home, '.open-marketing');
}

/** Validate before opening resources; local boot has no production or non-loopback variant. */
export function parseLocalEnvironment(required: { env: Readonly<Record<string, string | undefined>> }): Outcome<{ stateRoot: string; host: '127.0.0.1'; port: number; timezone: string }> {
    const schema = z.strictObject({
        mode: z.literal('local-sandbox'),
        stateRoot: z.string().min(1).max(4096).refine(isAbsolute).refine(value => value !== '/').refine(value => !value.includes('\0')),
        host: z.literal('127.0.0.1'), port: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(0).max(65535)),
        timezone: z.string().min(1).max(64).refine(value => isTimeZone({ value })),
    });
    const parsed = schema.safeParse({ mode: required.env.OM_MODE ?? 'local-sandbox', stateRoot: required.env.OM_STATE_ROOT,
        host: required.env.OM_HOST ?? '127.0.0.1', port: required.env.OM_PORT ?? '0', timezone: required.env.OM_TIMEZONE ?? 'UTC' });
    if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Local boot requires an absolute OM_STATE_ROOT, OM_MODE=local-sandbox, OM_HOST=127.0.0.1 and OM_PORT=0..65535' });
    return { ok: true, value: parsed.data };
}

/** Owner allowance resets at local midnight; the executable supplies the host's IANA zone. */
function isTimeZone({ value }: { value: string }): boolean {
    try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { /* Intl rejects unsupported zones by throwing during construction. */ return false; }
}

function sameToken(required: { expected: string; candidate: string | undefined }): boolean {
    if (!required.candidate || !tokenSchema.safeParse(required.candidate).success) return false;
    return timingSafeEqual(Buffer.from(required.expected), Buffer.from(required.candidate));
}

function bearerToken(required: { authorization: string | undefined }): string | undefined {
    return required.authorization?.startsWith('Bearer ') ? required.authorization.slice(7) : undefined;
}

/** Cookie names include the loopback port because browsers share cookies across ports.
 * Independent state roots can therefore share a browser; duplicates still fail closed. */
function cookieToken(required: { cookie: string | undefined; origin: string }): string | undefined {
    const prefix = `om_owner_${new URL(required.origin).port}=`;
    const matches = (required.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(prefix));
    return matches.length === 1 ? matches[0].slice(prefix.length) : undefined;
}

/** Browser navigation can explain recovery without reading or issuing any credential. */
export function ownerSignInRequired({ request, message }: { request: HttpRequest; message: string }): HttpResponse {
    const wantsHtml = request.headers?.accept?.split(',').some(value => value.split(';')[0].trim() === 'text/html');
    if (request.method !== 'GET' || request.path.startsWith('/api/') || !wantsHtml)
        return { status: 401, body: localFailure({ code: 'unauthenticated', message }) };
    return { status: 401, contentType: 'text/html; charset=utf-8', headers: {
        'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(signInStyles).digest('base64')}'; frame-ancestors 'none'`, vary: 'Accept',
    }, body: `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Open Marketing</title>
<style>${signInStyles}</style>
<main><h1>Sign in to Open Marketing</h1>
<p>This browser isn't signed in. The link may have expired or opened in another browser.</p>
<h2>Get a new sign-in link</h2>
<p><strong>Desktop app:</strong> in its Help menu, choose <strong>Open in Your Browser</strong>.</p>
<p><strong>Started from a terminal, using your browser:</strong></p>
<p>In that terminal, press <kbd>Enter</kbd>. A new sign-in link opens in your default browser, or is printed there if you started with <code>--no-open</code>.</p>
<p>If nothing happens, press <kbd>Ctrl+C</kbd> and run the same start command again.</p>
</main></html>` };
}

/** Commit a document at the listener origin before navigating with a Strict cookie. */
function crossSiteBootstrapLanding({ request }: { request: HttpRequest }): boolean {
    const site = request.headers?.['sec-fetch-site'];
    return site === 'cross-site' || site === 'same-site';
}

function landingResponse({ target, headers }: { target: string; headers: Record<string, string> }): HttpResponse {
    return { status: 200, contentType: 'text/html; charset=utf-8',
        headers: { ...headers, 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" },
        body: `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><title>Open Marketing</title><a href="${target}">Continue to Open Marketing</a></html>` };
}

const landedParam = 'om_landed';

/** A page opened from another site arrives without the Strict cookie, even when the owner is signed in. Ask
 * again from this origin, once: the marker stops a second landing, and keeps the request from being a reload. */
export function crossSiteSignInLanding({ request }: { request: HttpRequest }): HttpResponse | undefined {
    if (!crossSiteBootstrapLanding({ request }) || request.headers?.['sec-fetch-mode'] !== 'navigate') return undefined;
    if (request.method !== 'GET' || request.path.startsWith('/api/') || request.query?.[landedParam] !== undefined) return undefined;
    const query = new URLSearchParams({ ...request.query, [landedParam]: '1' });
    return landingResponse({ target: '/' + request.path.replace(/^[/\\]+/, '').replace(/["<>&]/g, encodeURIComponent) + '?' + query.toString().replaceAll('&', '&amp;'),
        headers: { 'cache-control': 'no-store' } });
}

/** The launch link is single-use. Browser and external credentials have separate audiences. */
export function createLocalAuth(required: {
    clock: ClockPort; bootstrapToken: string; studioToken: string; mcpToken: string; mode(): 'open' | 'locked';
}) {
    let bootstrap = tokenSchema.parse(required.bootstrapToken);
    const studioToken = tokenSchema.parse(required.studioToken);
    const mcpToken = tokenSchema.parse(required.mcpToken);
    let expiresAt = 0;
    let used = false;

    function ownerCookie({ origin }: { origin: string }): string {
        return `om_owner_${new URL(origin).port}=${studioToken}; HttpOnly; SameSite=Strict; Path=/`;
    }

    function hasOwnerCookie({ request, origin }: { request: HttpRequest; origin: string }): boolean {
        return sameToken({ expected: studioToken, candidate: cookieToken({ cookie: request.headers?.cookie, origin }) });
    }

    function bootstrapResponse(input: { request: HttpRequest; origin: string }): HttpResponse {
        const valid = matchesRoute({ request: input.request, route: 'GET /bootstrap' }) && expiresAt > 0 && !used && required.clock.now({}) < expiresAt
            && sameToken({ expected: bootstrap, candidate: input.request.query?.token });
        if (!valid) return ownerSignInRequired({ request: input.request, message: 'Bootstrap is invalid, expired or already used' });
        used = true;
        const headers = { 'set-cookie': ownerCookie(input), 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
        if (crossSiteBootstrapLanding(input)) return landingResponse({ target: '/', headers });
        return { status: 303, body: '', contentType: 'text/plain; charset=utf-8', headers: { ...headers, location: '/' } };
    }

    return {
        sessionResponse(input: { request: HttpRequest; origin: string }): HttpResponse | undefined {
            const { request } = input;
            if (request.path === '/bootstrap') return bootstrapResponse(input);
            if (matchesRoute({ request, route: 'GET /signin' }))
                return hasOwnerCookie(input) ? { status: 303, body: '', headers: { location: '/' } }
                    : ownerSignInRequired({ request, message: 'Owner authentication required' });
            if (matchesRoute({ request, route: 'GET /api/safety/approval-session' }))
                return { status: 200, headers: { 'cache-control': 'no-store' }, body: { ok: true, value: { signedIn: hasOwnerCookie(input) } } };
            return undefined;
        },
        verifyStudio(input: { request: HttpRequest; origin: string }): boolean {
            return hasOwnerCookie(input) && input.request.headers?.origin === input.origin;
        },
        verify(input: { request: HttpRequest; origin: string; bearerOnly?: true; requireCredentials?: boolean }): Outcome<void> {
            if (required.mode() === 'open' && !input.requireCredentials) return { ok: true, value: undefined };
            const { request, origin } = input;
            const bearer = request.authorization;
            const usesBearer = input.bearerOnly || bearer !== undefined;
            const candidate = usesBearer ? bearerToken({ authorization: bearer }) : cookieToken({ cookie: request.headers?.cookie, origin });
            if (!sameToken({ expected: usesBearer ? mcpToken : studioToken, candidate }))
                return localFailure({ code: 'unauthenticated', message: 'Owner authentication required' });
            if (!usesBearer && request.method !== 'GET' && request.headers?.origin !== origin)
                return localFailure({ code: 'forbidden', message: 'Studio writes must use the local server origin' });
            return { ok: true, value: undefined };
        },
        lockResponse({ origin }: { origin: string }): HttpResponse {
            return { status: 200, headers: { 'set-cookie': ownerCookie({ origin }), 'cache-control': 'no-store' },
                body: { ok: true, value: { localAccess: 'locked', mcpToken } } };
        },
        studioUrl(input: { origin: string }): string {
            if (expiresAt === 0) expiresAt = required.clock.now({}) + 180_000;
            return `${input.origin}/bootstrap?token=${bootstrap}`;
        },
        /** A new single-use link; any older unused one stops working. Signed-in browsers keep their cookie.
         * No route or tool calls this: only the process that started the server can ask.
         */
        renewLink(input: { origin: string; token: string }): string {
            bootstrap = tokenSchema.parse(input.token);
            used = false;
            expiresAt = required.clock.now({}) + 180_000;
            return `${input.origin}/bootstrap?token=${bootstrap}`;
        },
    };
}
