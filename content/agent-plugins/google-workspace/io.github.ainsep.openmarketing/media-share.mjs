const id = 'google-workspace';
const label = 'Google Drive';
const origin = 'https://www.googleapis.com';
const files = origin + '/drive/v3/files';
class ShareError extends Error {}
const chunkBytes = 8 * 1024 * 1024;
const safeId = /^[a-zA-Z0-9_-]{1,192}$/;

/** @typedef {{ accessToken: string, signal?: AbortSignal, trace: Record<string, string> }} ProviderCall */
/** @typedef {ProviderCall & { remoteRef: string }} RemoteFile */
/** @typedef {{ response: Response, signal: AbortSignal }} DriveReply */
/** @typedef {ProviderCall & { url: string, init?: RequestInit }} DriveCall */
/** @template T
 * @typedef {(input: DriveCall, options: { consume(input: DriveReply): Promise<T> }) => Promise<T>} DriveRequest */

/** Map Jini's published connection and its least-privilege base scope into OM's OAuth host. */
export function oauth({ registryJson }) {
  const { connections: [connection] } = registryJson({ path: '@jini-ai/agent-plugins/google-workspace/jini-connections.json' });
  const { baseScopes } = registryJson({ path: '@jini-ai/agent-plugins/google-workspace/products.json' });
  return { provider: { providerId: id, label, supportedGrants: ['authorization_code'],
    authorizationEndpoint: connection.authorizationEndpoint, tokenEndpoint: connection.tokenEndpoint,
    defaultScopes: baseScopes, usesPkce: true, clientAuth: 'client_secret_post' },
    extraAuthorizationParams: { ...connection.authorizationParams.public } };
}

export function createMediaShareProvider({ fetch, json, createDeadlineSignal }) {
  /** @template T
   * @param {DriveCall} input
   * @param {{ consume(input: DriveReply): Promise<T> }} options
   */
  async function request({ url, accessToken, signal: parent, trace, init }, { consume }) {
    if (!accessToken?.trim()) throw new ShareError('Sharing access token required');
    const { signal, dispose } = createDeadlineSignal({ waitMs: 30_000 }, { signal: parent });
    try {
      const response = await fetch(url, {
        ...init, headers: { ...trace, authorization: 'Bearer ' + accessToken, ...init?.headers },
        redirect: 'manual', signal,
      });
      return await consume({ response, signal });
    } catch (error) {
      if (error instanceof ShareError) throw error;
      throw new ShareError('Sharing request failed');
    } finally { dispose(); }
  }

  /** @param {ProviderCall & { filename: string, contentType: string, bytes: Uint8Array }} input */
  async function upload(input) {
    const session = await request({ ...input, url: origin + '/upload/drive/v3/files?uploadType=resumable&fields=id',
      init: { method: 'POST', headers: { 'content-type': 'application/json', 'x-upload-content-type': input.contentType,
        'x-upload-content-length': String(input.bytes.byteLength) }, body: JSON.stringify({ name: input.filename }) } }, { consume: resumableSession });
    const total = input.bytes.byteLength;
    let offset = 0;
    const maxChunks = Math.ceil(total / chunkBytes) + 4;
    for (let attempt = 0; attempt < maxChunks && offset < total; attempt++) {
      const end = Math.min(offset + chunkBytes, total);
      const sent = await sendChunk({ ...input, request, json, session, offset, end, total, recover: attempt + 1 < maxChunks });
      if (sent.id) return sent.id;
      offset = sent.offset;
    }
    throw new ShareError('Drive upload did not finish');
  }

  /** @param {RemoteFile} input */
  async function publish(input) {
    const url = files + '/' + input.remoteRef + '/permissions?fields=id,type,role,allowFileDiscovery';
    const permission = await request({ ...input, url, init: { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }) } }, { consume: json });
    if (permission?.type !== 'anyone' || permission.role !== 'reader' || permission.allowFileDiscovery !== false)
      throw new ShareError('Drive did not confirm an unlisted viewer link');
    return { url: 'https://drive.google.com/file/d/' + input.remoteRef + '/view' };
  }

  /** @param {RemoteFile} input */
  async function revoke(input) {
    const url = files + '/' + input.remoteRef + '/permissions';
    const page = await request({ ...input, url: url + '?fields=permissions(id,type),nextPageToken' }, { async consume({ response, signal }) {
      if (response.status !== 404) return json({ response, signal });
      await response.body?.cancel();
      return null;
    } });
    if (page === null) return;
    if (page?.nextPageToken || !Array.isArray(page?.permissions) || page.permissions.length > 100) throw new ShareError('Drive permissions unavailable');
    for (const permission of page.permissions) {
      if (permission?.type !== 'anyone') continue;
      await request({ ...input, url: url + '/' + fileId({ value: permission }), init: { method: 'DELETE' } }, { consume: confirmRemoval });
    }
  }
  return { id, label, priority: 0, expiry: false, upload, publish, revoke };
}

async function resumableSession({ response }) {
  await response.body?.cancel();
  const value = response.headers.get('location');
  const url = value && new URL(value);
  if (!response.ok || !url || url.origin !== origin || url.username || url.password ||
      url.pathname !== '/upload/drive/v3/files' || !url.searchParams.has('upload_id')) throw new ShareError('Invalid Drive upload session');
  return url.href;
}

/** @param {ProviderCall & {
 * request: DriveRequest<{ id: string } | { offset: number } | null>,
 * json: (input: DriveReply) => Promise<unknown>,
 * session: string, bytes: Uint8Array, offset: number, end: number, total: number, recover: boolean
 * }} input */
async function sendChunk({ request, json, session, accessToken, signal, trace, bytes, offset, end, total, recover }) {
  const call = { url: session, accessToken, signal, trace };
  /** @param {DriveReply} input */
  const consume = async ({ response, signal: deadline }) => {
    if (response.ok) return { id: fileId({ value: await json({ response, signal: deadline }) }) };
    await response.body?.cancel();
    return { offset: nextOffset({ response, total, offset, end }) };
  };
  let fetched = false;
  const reply = await request({ ...call, init: { method: 'PUT', headers: { 'content-range': 'bytes ' + offset + '-' + (end - 1) + '/' + total },
    body: bytes.subarray(offset, end) } }, { async consume(input) {
    if (input.response.status >= 500 && recover) {
      await input.response.body?.cancel();
      return null;
    }
    fetched = true;
    return consume(input);
  } }).catch(error => {
    if (fetched) throw error;
    return null;
  });
  if (reply) return reply;
  if (!recover || signal?.aborted) throw new ShareError('Drive upload interrupted');
  return request({ ...call, init: { method: 'PUT', headers: { 'content-range': 'bytes */' + total } } }, { consume });
}

/** @param {DriveReply} input */
async function confirmRemoval({ response }) {
  await response.body?.cancel();
  if (!response.ok && response.status !== 404) throw new ShareError('Drive did not confirm revocation');
}

function nextOffset({ response, total, offset, end }) {
  if (response.status !== 308) throw new ShareError('Drive upload refused');
  const range = response.headers.get('range');
  const match = range && /^bytes=0-(\d{1,10})$/.exec(range);
  const next = match ? Number(match[1]) + 1 : 0;
  if (next < offset || next > end || next >= total) throw new ShareError('Invalid Drive upload offset');
  return next;
}

function fileId({ value }) {
  if (typeof value?.id !== 'string' || !safeId.test(value.id)) throw new ShareError('Invalid Drive identifier');
  return value.id;
}
