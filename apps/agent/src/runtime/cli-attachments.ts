import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { chatMaxImages, chatImageMaxBytes, chatImagesMaxBytes, type AssistantContext, type StartRunRequest } from '@open-marketing/contracts';

export type AttachmentFiles = Pick<typeof import('node:fs/promises'), 'mkdir' | 'mkdtemp' | 'realpath' | 'writeFile'>;

/** Claude keys its sessions by cwd. Give every turn the same scoped workspace under the private agent root. */
export async function prepareCliWorkspace(required: { fs: AttachmentFiles; root: string; run: StartRunRequest }): Promise<string> {
 const { fs, root, run } = required;
 const scope = createHash('sha256').update(JSON.stringify([run.context.scope, run.conversationId])).digest('hex');
 const cwd = join(root, '.om-session-' + scope);
 await fs.mkdir(cwd, { mode: 0o700, recursive: true });
 // Jini refuses to stage images below a linked folder, so hand on the real path.
 return fs.realpath(cwd);
}
/** Decode only grant-resolved bytes. The runtime owns signature checks, private files and cleanup. */
export function stageResolvedImages(required: { root: string; images: NonNullable<AssistantContext['images']>;
 stage: typeof import('@jini-ai/agent-runtime').stageCliImages; signal: AbortSignal }) {
 required.signal.throwIfAborted();
 const images = required.images.map(({ mimeType, data }) => ({ mimeType, bytes: Buffer.from(data, 'base64') }));
 return required.stage({ root: required.root, images }, { signal: required.signal, maxFiles: chatMaxImages,
  maxFileBytes: chatImageMaxBytes, maxTotalBytes: chatImagesMaxBytes });
}
