import type { ChatAttachment } from '@jini-ai/chat';
import { cacheAttachmentPreviewSource } from '@jini-ai/chat/react';
import { addonZipExtension } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../shared/api/index.js';

/** The text types Jini's preview modal renders; anything else still opens through the media URL. */
const textPreviewName = /\.(txt|md|markdown|json|csv|tsv|log|yaml|yml|xml)$/i;

type MediaPort = NonNullable<StudioApiPort['media']>;
type ReadContent = NonNullable<MediaPort['content']>;

/** Load a saved attachment's bytes into Jini's preview cache so its modal can show them.
 * Jini only caches files picked in this page session, so a reopened chat has none.
 * Returns the reason when the bytes could not be read, otherwise an empty string.
 * @complexity O(bytes). @example await primeRestoredAttachment({ attachment, read })
 */
async function primeRestoredAttachment(required: { attachment: ChatAttachment; read: ReadContent }): Promise<string> {
  const { attachment, read } = required;
  try {
    const result = await read({ id: attachment.path });
    if (!result.ok) return result.error.message;
    cacheAttachmentPreviewSource({ path: attachment.path, file: new File([result.value], attachment.name) });
    return '';
  } catch (error) { return error instanceof Error ? error.message : String(error); }
}

type SentMessages = readonly { readonly id: string; readonly attachments?: readonly ChatAttachment[] }[];

/** The saved document behind a clicked chip on a sent message, or undefined for any other click. */
function sentDocument(required: { chip: Element; messages: SentMessages }): ChatAttachment | undefined {
  const row = required.chip.closest<HTMLElement>('.jini-message-user[data-message-id]');
  if (!row) return undefined;
  const index = Array.from(row.querySelectorAll('.jini-message-attachment-chip')).indexOf(required.chip);
  const attachment = required.messages.find(message => message.id === row.dataset.messageId)?.attachments?.[index];
  return attachment?.kind === 'file' && !addonZipExtension.test(attachment.name) ? attachment : undefined;
}

/** Route a click on a sent document chip. Text files load their saved bytes and then replay the click,
 * so Jini's own preview modal opens; other documents open through the scoped media URL.
 * `replay` marks the second click so it passes through to Jini.
 * @example openSentAttachment({ event, messages, media, replay, onError })
 */
export function openSentAttachment(required: {
  event: { target: EventTarget; stopPropagation(): void };
  messages: SentMessages;
  media: MediaPort | undefined;
  replay: { current: boolean };
  onError: (input: { message: string }) => void;
}): void {
  const { event, media, replay, onError } = required;
  const chip = (event.target as Element).closest<HTMLElement>('.jini-message-attachment-chip');
  if (!chip || replay.current || !media) return;
  const attachment = sentDocument({ chip, messages: required.messages });
  if (!attachment) return;
  event.stopPropagation();
  const read = media.content;
  if (!read || !textPreviewName.test(attachment.name)) {
    window.open(media.contentUrl({ id: attachment.path }), '_blank', 'noopener');
    return;
  }
  onError({ message: '' });
  void primeRestoredAttachment({ attachment, read }).then(cause => {
    if (cause) return onError({ message: `${attachment.name}: ${cause}` });
    replay.current = true;
    chip.click();
    replay.current = false;
  });
}
