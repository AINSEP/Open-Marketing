import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { callContextSchema, capabilityCatalog, pluginConfigurationSchema, serviceContextSchema } from '@open-marketing/contracts';
import type { CapabilityOutput, Outcome, PluginCapability, PluginCapabilityDependencies } from '@open-marketing/contracts';
import { failure } from './boundary.js';
import { vendorIdSchema } from './commands.js';
import { fetchGraphResponse, organicGraphVersion } from './instagram-fetch.js';
import { pageAccountSchema } from './page-accounts.js';

const publication = 'organic.publish-image.v1';
const graph = 'https://graph.facebook.com/' + organicGraphVersion;
const pageReceipt = z.object({ id: vendorIdSchema, access_token: z.string().min(1).max(4096).regex(/^[!-~]+$/) });
const photoReceipt = z.object({ post_id: z.string().regex(/^[1-9][0-9]{0,31}_[1-9][0-9]{0,31}$/) });
const imageTypes = z.enum(['image/jpeg', 'image/png']);
const contextSchema = callContextSchema.or(serviceContextSchema);
type PostResult = Outcome<CapabilityOutput<typeof publication>>;
const unknownPost = { ok: true, value: { status: 'unknown' } } as const;

/** The host supplies approved bytes and a guarded fetch for this invocation. */
export function createPageImagePublisher(dependencies: PluginCapabilityDependencies): PluginCapability<typeof publication> {
  return async (call, options) => {
    const config = pluginConfigurationSchema.safeParse(dependencies.configuration);
    const context = contextSchema.safeParse(call.context);
    const input = capabilityCatalog[publication].input.safeParse(call.input);
    if (!config.success || !context.success || !input.success)
      return failure({ code: 'invalid_input', message: 'Invalid picture publication input.' });
    const { scope, connectionId, accountId } = config.data;
    const pageAccount = pageAccountSchema.safeParse(accountId);
    if (!pageAccount.success || !isDeepStrictEqual({ scope, connectionId, accountId }, { scope: context.data.scope, ...call.connection }))
      return failure({ code: 'forbidden', message: 'Select the linked Page account for this post.' });
    const image = approvedImage({ image: dependencies.publicationImage, digest: input.data.image.sha256 });
    if (!image.ok) return image;
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(options?.signal ? [options.signal] : [])]);
    const pageId = pageAccount.data.slice('page-'.length);
    const token = await pageToken({ dependencies, connectionId, accountId, pageId, signal });
    if (!token.ok) return token;
    return publishPhoto({ dependencies, pageId, token: token.value, text: input.data.text, ...image.value, signal });
  };
}

function approvedImage({ image, digest }: { image: PluginCapabilityDependencies['publicationImage']; digest: string }) {
  // A caller cannot turn a media reference alone into a publication.
  if (!image) return failure<never>({ code: 'forbidden', message: 'The approved picture is unavailable.' });
  const type = imageTypes.safeParse(image.contentType);
  if (!type.success || !image.bytes.byteLength) return failure<never>({ code: 'invalid_input', message: 'Select a JPEG or PNG picture.' });
  const bytes = new Uint8Array(image.bytes);
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    return failure<never>({ code: 'conflict', message: 'The approved picture changed.' });
  return { ok: true as const, value: { bytes, type: type.data } };
}

async function pageToken({ dependencies, connectionId, accountId, pageId, signal }: {
  dependencies: PluginCapabilityDependencies; connectionId: string; accountId: string; pageId: string; signal: AbortSignal;
}): Promise<Outcome<string>> {
  try {
    signal.throwIfAborted();
    const credential = await dependencies.credentials.access({ connectionId, accountId }, { signal });
    if (!credential.ok) return credential;
    signal.throwIfAborted();
    const { result } = await fetchGraphResponse({ fetch: dependencies.fetch, pacing: dependencies, credential: credential.value,
      url: graph + '/' + pageId + '?fields=id,access_token',
      init: { method: 'GET', headers: { Authorization: 'Bearer ' + credential.value.accessToken }, redirect: 'error', signal },
    }, { read: true });
    const page = pageReceipt.safeParse(result.ok ? result.value : undefined);
    // A Page token must come from the exact linked Page node.
    if (page.data?.id !== pageId)
      return failure({ code: 'forbidden', message: 'The Page token is unavailable. Reconnect with pages_manage_posts and access to create Page content.' });
    return { ok: true, value: page.data.access_token };
  } catch {
    return failure({ code: 'unavailable', message: 'Could not verify the Page token. No photo request was sent.' });
  }
}

/** Use the multipart photo edge documented by the vendor SDK. Encode the caption directly
 * so FormData's line-ending normalization cannot change the approved text. */
function photoBody({ bytes, type, text }: { bytes: Uint8Array<ArrayBuffer>; type: z.infer<typeof imageTypes>; text: string }) {
  const boundary = randomUUID();
  const extension = type === 'image/jpeg' ? 'jpg' : 'png';
  const body = new Blob([
    `--${boundary}\r\nContent-Disposition: form-data; name="picture"; filename="photo.${extension}"\r\nContent-Type: ${type}\r\n\r\n`, bytes,
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n`, text,
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="published"\r\n\r\ntrue\r\n--${boundary}--\r\n`,
  ], { type: 'multipart/form-data; boundary=' + boundary });
  return body;
}

async function publishPhoto({ dependencies, pageId, token, signal, ...picture }: Parameters<typeof photoBody>[0] & {
  dependencies: PluginCapabilityDependencies; pageId: string; token: string; signal: AbortSignal;
}): Promise<PostResult> {
  if (signal.aborted) return failure({ code: 'cancelled', message: 'Picture publication cancelled before upload.' });
  try {
    const { response, result } = await fetchGraphResponse({ fetch: dependencies.fetch, pacing: dependencies,
      url: graph + '/' + pageId + '/photos', credential: { accessToken: token },
      init: { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: photoBody(picture), redirect: 'error', signal },
    });
    if (response.status >= 400 && response.status < 500) return { ok: true, value: { status: 'rejected' } };
    const post = photoReceipt.safeParse(result.ok ? result.value : undefined).data;
    // A photo id by itself does not confirm a published feed post.
    if (!post?.post_id.startsWith(pageId + '_')) return unknownPost;
    return { ok: true, value: { status: 'published', postId: post.post_id } };
  } catch {
    // The write may have reached the Page. Do not send it again.
    return unknownPost;
  }
}
