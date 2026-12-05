import { boundedJsonSchema, type AddonKind, type InstallAddon, type Outcome } from '@open-marketing/contracts';
import type { StudioApiPort } from './types.js';

type Attachments = NonNullable<StudioApiPort['attachments']>;
type UploadContext = { kind?: AddonKind; signal: AbortSignal };

/** Keep archive bytes off the JSON tool-call transport. */
export async function stageAddonArchive(required: UploadContext & { file: File; attachments: Attachments }): Promise<Outcome<unknown>> {
  const staged = await required.attachments.upload({ file: required.file, signal: required.signal });
  return staged.ok ? packageReference({ kind: required.kind, id: staged.value.path, name: staged.value.name }) : staged;
}

/** Preserve relative paths when staging folders, with the existing bounded inline fallback. */
export async function stagePreparedAddon(required: {
  request: InstallAddon; attachments?: Attachments; signal: AbortSignal;
}): Promise<Outcome<unknown>> {
  const { request, attachments, signal } = required;
  const { kind, upload } = request;
  if (attachments?.uploadFolder && upload.kind === 'files') {
    const staged = await attachments.uploadFolder({ name: upload.files[0].path.split('/')[0], upload, signal });
    return staged.ok ? packageReference({ kind, ...staged.value }) : staged;
  }
  return boundedJsonSchema.safeParse(request).success ? { ok: true, value: request } : addonUploadFailure();
}

export function addonUploadFailure(): Outcome<never> {
  return { ok: false, error: { code: 'invalid_input', message: 'Choose a folder or ZIP up to 32 MiB and 4096 files.', retryable: false } };
}

function packageReference(required: { kind?: AddonKind; id: string; name: string }): Outcome<unknown> {
  return { ok: true, value: { kind: required.kind, upload: { kind: 'attachmentRef', ref: { id: required.id, name: required.name } } } };
}
