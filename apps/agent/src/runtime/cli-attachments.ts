import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { AssistantContext, StartRunRequest } from '@open-marketing/contracts';

export type AttachmentFiles = Pick<typeof import('node:fs/promises'), 'mkdir' | 'mkdtemp' | 'writeFile' | 'rm'>;

/** Claude keys its sessions by cwd. Give every turn the same scoped workspace under the private agent root. */
export async function prepareCliWorkspace(required: { fs: AttachmentFiles; root: string; run: StartRunRequest }): Promise<string> {
 const { fs, root, run } = required;
 const scope = createHash('sha256').update(JSON.stringify([run.context.scope, run.conversationId])).digest('hex');
 const cwd = join(root, '.om-session-' + scope);
 await fs.mkdir(cwd, { mode: 0o700, recursive: true });
 return cwd;
}
/** Materialize only grant-resolved bytes under the existing CLI root. Names never use client paths.
 * Private random directories bind owner/workspace/run; callers dispose after the process settles.
 * Removable host shim: Jini currently accepts paths/pixels but does not stage OM run-context bytes.
 * @complexity O(total image bytes), <=4 files/100 MB; partial writes remove the entire private directory.
 */
export async function stageCliImages(required: { fs: AttachmentFiles; root: string; run: StartRunRequest; images: NonNullable<AssistantContext['images']> }) {
  const scope = createHash('sha256').update(JSON.stringify([required.run.context.scope, required.run.runId])).digest('hex');
  const root = await required.fs.mkdtemp(join(required.root, '.om-chat-' + scope + '-'));
  const close = (): Promise<void> => required.fs.rm(root, { recursive: true, force: true });
  try {
    const paths: string[] = [];
    for (const [index, image] of required.images.entries()) {
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[image.mimeType];
      const path = join(root, index + '.' + extension);
      await required.fs.writeFile(path, Buffer.from(image.data, 'base64'), { mode: 0o400, flag: 'wx' });
      paths.push(path);
    }
    return { paths, root, close };
  } catch (error) { await close(); throw error; }
}
