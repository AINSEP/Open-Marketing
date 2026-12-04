import { useEffect, useRef, useState } from 'react';
import type { MediaApiPort } from '@jini-ai/admin/media';
import { mediaUploadAccept, readFileAsBase64 } from '@jini-ai/admin/screens/media/rules';
import { AdminApiError, describeApiError } from '@jini-ai/core/admin-runtime';
import { MEDIA_MAX_UPLOAD_BYTES } from '@jini-ai/core/contracts/site/media-upload-limits';
import { useFileDropzone, useT, type UseFileDropzoneResult } from '@jini-ai/ui';
import { useFetchMutation } from '@jini-ai/ui/fetch-query';

export const mediaFileAccept = mediaUploadAccept({ tab: 'all' }).replace(',image/svg+xml', '');

export interface MediaUploadModel extends UseFileDropzoneResult {
  available: boolean;
  busy: boolean;
  selected: string;
  uploaded: boolean;
  error: string | null;
  press(): void;
  clear(): void;
}

/** Bind the shared picker and drop target to the same staged selection and media cache. */
export function useMediaUpload({ api, available }: { api: MediaApiPort; available: boolean }): MediaUploadModel {
  const t = useT();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const { mutate } = useFetchMutation({
    async run({ input: { file, signal } }: { input: { file: File; signal: AbortSignal } }) {
      signal.throwIfAborted();
      if (file.size > MEDIA_MAX_UPLOAD_BYTES) throw new AdminApiError({ status: 413, message: t('File is too large.') });
      const dataBase64 = await readFileAsBase64({ file });
      signal.throwIfAborted();
      return api.upload({ filename: file.name, contentType: file.type, dataBase64 }, { signal });
    },
  }, { invalidates: [['media']] });

  function select({ next }: { next: File[] }) {
    if (!available || active.current) return;
    setFiles(next);
    setError(null);
    setUploaded(false);
  }
  const dropzone = useFileDropzone({ onFiles: next => select({ next }), onError: setError });

  async function sendFiles() {
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setUploaded(false);
    setError(null);
    let completed = 0;
    try {
      for (const file of files) {
        await mutate({ input: { file, signal: request.signal } });
        completed += 1;
      }
    } catch (e) {
      if (!request.signal.aborted) setError(describeApiError({ e, fallback: t('Upload failed.') }));
    } finally {
      active.current = null;
      if (!request.signal.aborted) {
        setFiles(files.slice(completed));
        setUploaded(completed > 0);
        setBusy(false);
      }
    }
  }

  function press() {
    if (!available || active.current) return;
    if (files.length === 0) dropzone.openPicker();
    else void sendFiles();
  }

  return { ...dropzone, available, busy, selected: files.map(file => file.name).join(', '), uploaded, error, press, clear: () => select({ next: [] }) };
}
