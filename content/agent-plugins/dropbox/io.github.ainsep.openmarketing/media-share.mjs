const id = 'dropbox';
const label = 'Dropbox';
const api = 'https://api.dropboxapi.com/2/';
const content = 'https://content.dropboxapi.com/2/';
class ShareError extends Error {}
const chunkBytes = 8 * 1024 * 1024;

/** @typedef {{ accessToken: string, signal?: AbortSignal, trace: Record<string, string> }} ProviderCall */
/** @typedef {ProviderCall & { operationId: string, filename: string, bytes: Uint8Array }} Upload */
/** @typedef {ProviderCall & { remoteRef: string }} RemoteFile */
/** @typedef {ProviderCall & { route: string, metadata: object, bytes?: Uint8Array }} DropboxCall */
/** @template T
 * @typedef {(input: DropboxCall, options: { consume(input: { response: Response, signal: AbortSignal }): Promise<T> }) => Promise<T>} DropboxRequest */

export function createMediaShareProvider({ fetch, json, createDeadlineSignal }) {
  async function request({ accessToken, signal: parent, trace, route, metadata, bytes }, { consume }) {
    if (!accessToken?.trim()) throw new ShareError('Sharing access token required');
    const binary = bytes !== undefined;
    const headers = { ...trace, authorization: 'Bearer ' + accessToken, 'content-type': binary ? 'application/octet-stream' : 'application/json' };
    if (binary) headers['Dropbox-API-Arg'] = asciiJson({ value: metadata });
    const { signal, dispose } = createDeadlineSignal({ waitMs: 30_000 }, { signal: parent });
    try {
      const response = await fetch((binary ? content : api) + route, { method: 'POST', headers, body: binary ? bytes : JSON.stringify(metadata),
        redirect: 'error', signal });
      return await consume({ response, signal });
    } catch (error) {
      if (error instanceof ShareError) throw error;
      throw new ShareError('Sharing request failed');
    } finally { dispose(); }
  }

  /** @param {DropboxCall} input */
  const read = input => request(input, { consume: json });

  /** @param {Upload} input */
  async function upload(input) {
    const session = await read({ ...input, route: 'files/upload_session/start', metadata: { close: false }, bytes: new Uint8Array(0) });
    if (typeof session?.session_id !== 'string' || session.session_id.length > 256) throw new ShareError('Invalid Dropbox upload session');
    let offset = 0;
    while (offset + chunkBytes < input.bytes.byteLength) {
      await append({ ...input, request, sessionId: session.session_id, offset });
      offset += chunkBytes;
    }
    const path = '/' + input.operationId.replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + safeName({ filename: input.filename });
    const file = await read({ ...input, route: 'files/upload_session/finish', bytes: input.bytes.subarray(offset),
      metadata: { cursor: { session_id: session.session_id, offset }, commit: { path, mode: 'add', autorename: false, mute: true, strict_conflict: true } } });
    if (typeof file?.id !== 'string' || !/^id:[A-Za-z0-9_-]{1,256}$/.test(file.id)) throw new ShareError('Invalid Dropbox file identifier');
    return file.id;
  }

  /** @param {RemoteFile & { expiresAt?: number }} input */
  async function publish(input) {
    const expires = input.expiresAt === undefined ? undefined : new Date(input.expiresAt).toISOString().replace('.000Z', 'Z');
    const link = await read({ ...input, route: 'sharing/create_shared_link_with_settings', metadata: { path: input.remoteRef,
      settings: { audience: 'public', access: 'viewer', ...(expires ? { expires } : {}) } } });
    const permissions = link?.link_permissions;
    const audience = permissions?.effective_audience?.['.tag'] ?? permissions?.resolved_visibility?.['.tag'];
    if (!publicViewer({ audience, permissions }))
      throw new ShareError('Dropbox did not confirm public viewer access');
    return { url: linkUrl({ value: link.url }), ...(link.expires ? { expiresAt: Date.parse(link.expires) } : {}) };
  }

  /** @param {RemoteFile & { url?: string }} input */
  async function revoke(input) {
    const links = input.url ? [{ url: input.url }] : await directLinks({ ...input, read });
    for (const link of links) await revokeUrl({ ...input, request, json, url: linkUrl({ value: link.url }) });
  }
  return { id, label, priority: 1, expiry: true, upload, publish, revoke };
}

/** @param {Upload & { request: DropboxRequest<void>, sessionId: string, offset: number }} input */
async function append(input) {
  await input.request({ ...input, route: 'files/upload_session/append_v2',
    metadata: { cursor: { session_id: input.sessionId, offset: input.offset }, close: false },
    bytes: input.bytes.subarray(input.offset, input.offset + chunkBytes) }, { async consume({ response }) {
    await response.body?.cancel();
    if (!response.ok) throw new ShareError('Dropbox upload chunk refused');
  } });
}

/** @param {RemoteFile & { read: (input: ProviderCall & { route: string, metadata: object }) => Promise<object> }} input */
async function directLinks(input) {
  const page = await input.read({ ...input, route: 'sharing/list_shared_links', metadata: { path: input.remoteRef, direct_only: true } });
  if (!Array.isArray(page?.links) || page.has_more || page.links.length > 100) throw new ShareError('Dropbox share list unavailable');
  return page.links;
}

/** @param {ProviderCall & { request: DropboxRequest<void>, json: (input: { response: Response, acceptedStatus?: number, signal: AbortSignal }) => Promise<object>, url: string }} input */
async function revokeUrl(input) {
  await input.request({ ...input, route: 'sharing/revoke_shared_link', metadata: { url: input.url } }, { async consume({ response, signal }) {
    if (response.status === 409) {
      const result = await input.json({ response, signal, acceptedStatus: 409 });
      if (result?.error?.['.tag'] === 'shared_link_not_found') return;
    } else {
      await response.body?.cancel();
      if (response.ok) return;
    }
    throw new ShareError('Dropbox did not confirm revocation');
  } });
}

function safeName({ filename }) {
  return filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[ .]+$/g, '').slice(-100) || 'media';
}
function asciiJson({ value }) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}
function linkUrl({ value }) {
  if (typeof value !== 'string' || !URL.canParse(value)) throw new ShareError('Invalid Dropbox link');
  const url = new URL(value);
  if (url.origin !== 'https://www.dropbox.com' || url.username || url.password) throw new ShareError('Invalid Dropbox link');
  return url.href;
}

function publicViewer({ audience, permissions }) {
  return audience === 'public' && permissions?.link_access_level?.['.tag'] === 'viewer' && permissions.require_password !== true;
}
