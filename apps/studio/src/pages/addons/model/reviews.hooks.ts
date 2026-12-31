import { readToolPage, type ToolPage } from '../../../shared/api/tool-pages.js';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { formatDateTime } from '../../../shared/ui/format-date.js';
import { z } from 'zod';
import { confirmationCardSchema, idSchema, type ConfirmationCard, type ToolCall } from '@open-marketing/contracts';
import type { IntegrationsPageProps, useMailProvider } from './integrations.hooks.js';

const reviewTime = { scheduledAt: z.number().int().nonnegative().max(8_640_000_000_000_000), timeZone: z.string().max(100) };
const draftContent = z.object({ recipient: z.email().max(254).nullable(), subject: z.string().min(1).max(200), body: z.string().min(1).max(4000) });
const mailDraft = draftContent.extend({
  draftId: idSchema, revision: z.number().int().positive(),
  review: z.object({ ...reviewTime, from: z.email(), pluginId: idSchema, connectionId: idSchema,
    cost: z.strictObject({ currency: z.literal('USD'), minorUnits: z.literal(0) }) }).optional(),
  state: z.enum(['draft', 'scheduled_for_review', 'due_for_review']),
});
const postReview = z.object({
  ...reviewTime, scheduleId: idSchema, revision: z.number().int().positive(), state: z.string().max(50),
  imageMode: z.literal('publish').optional(), destination: z.string().max(200).optional(), image: z.object({ assetId: idSchema, title: z.string().max(256) }).optional(),
  publisher: z.object({ accountId: idSchema, arguments: z.object({ text: z.string() }) }),
  reviewOperationId: idSchema, cardId: idSchema.optional(),
});
const mailPage = z.object({ items: mailDraft.array().max(20), cursor: idSchema.nullable().optional() });
const postPage = z.object({ items: postReview.array().max(20), cursor: idSchema.nullable().optional() });
export type EmailDraft = z.infer<typeof mailDraft>;
export type PostReview = z.infer<typeof postReview>;
type Props = IntegrationsPageProps & { mail: ReturnType<typeof useMailProvider> };
type DraftWriteTool = 'om_email_draft_save' | 'om_email_review_cancel';
type ReviewTool = DraftWriteTool | 'om_email_drafts_list' | 'om_posts_list';

async function call<T>({ api, runtime, name, input, schema, signal }: Props & {
  name: ReviewTool; input: ToolCall['input']; schema: z.ZodType<T>; signal?: AbortSignal;
}) {
  const result = await api.tool?.({ call: { name, input, operationId: runtime.ids.next({}) }, signal }).catch(() => { /* The review tool boundary surfaces the unavailable result. */ return undefined; });
  const value = schema.safeParse(result?.ok && result.value.status === 'completed' ? result.value.output : null);
  return value.success ? value.data : null;
}

async function readCard({ api, post, signal }: Props & { post: PostReview; signal?: AbortSignal }) {
  if (!post.cardId || post.state !== 'awaiting_approval') return null;
  const result = await api.approvalCard?.({ cardId: post.cardId, signal }).catch(() => { /* An unreadable card leaves the outgoing reply unapproved. */ return undefined; });
  const card = confirmationCardSchema.safeParse(result?.ok ? result.value : null);
  return card.success && card.data.cardId === post.cardId && card.data.operationId === post.reviewOperationId ? card.data : null;
}

export function useDraftsAndReviews(props: Props) {
  const [drafts, setDrafts] = useState<EmailDraft[]>([]);
  const [posts, setPosts] = useState<PostReview[]>([]);
  const [cards, setCards] = useState<ConfirmationCard[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lifecycle = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const refreshId = useRef(0);

  const [morePages, setMorePages] = useState({ mail: false, social: false });
  const mailRows = useRef<ToolPage<EmailDraft> | undefined>(undefined);
  const socialRows = useRef<ToolPage<PostReview> | undefined>(undefined);

  function readMail(signal?: AbortSignal, more?: boolean) {
    const previous = mailRows.current;
    return readToolPage({ count: more ? 20 : Math.max(20, previous?.items.length ?? 0), signal,
      read: page => call({ ...props, name: 'om_email_drafts_list', input: page, schema: mailPage, signal }) }, more ? previous : undefined);
  }
  function readSocial(signal?: AbortSignal, more?: boolean) {
    const previous = socialRows.current;
    return readToolPage({ count: more ? 20 : Math.max(20, previous?.items.length ?? 0), signal,
      read: page => call({ ...props, name: 'om_posts_list', input: page, schema: postPage, signal }) }, more ? previous : undefined);
  }

  async function load({ signal, more }: { signal?: AbortSignal; more?: 'mail' | 'social' } = {}) {
    const id = ++refreshId.current;
    const current = () => !signal?.aborted && id === refreshId.current;
    const [mail, social] = await Promise.all([
      more === 'social' ? mailRows.current : readMail(signal, more === 'mail'),
      more === 'mail' ? socialRows.current : readSocial(signal, more === 'social'),
    ]);
    if (!current()) return;
    if (!mail || !social) { setError('Drafts or post reviews could not be loaded.'); return; }
    const nextCards = await Promise.all(social.items.map(post => readCard({ ...props, post, signal })));
    if (!current()) return;
    setMorePages({ mail: Boolean(mail.cursor), social: Boolean(social.cursor) });
    mailRows.current = mail;
    socialRows.current = social;
    setError(''); setDrafts(mail.items); setPosts(social.items);
    setCards(nextCards.filter((card): card is ConfirmationCard => card !== null));
  }

  useEffect(() => {
    const active = props.runtime.abort();
    lifecycle.current = active;
    void load({ signal: active.signal });
    return () => active.abort();
  }, [props.api, props.runtime]);
  const refresh = () => { void load({ signal: lifecycle.current?.signal }); };
  const queued = posts.some(post => post.state === 'scheduled' || post.state === 'awaiting_approval');
  useEffect(() => {
    if (!queued) return;
    const timer = props.runtime.timers.schedule({ delayMs: 2_000, callback: refresh });
    return () => props.runtime.timers.cancel({ handle: timer });
  }, [posts, queued, props.runtime]);

  async function write({ name, input, notice }: { name: DraftWriteTool; input: ToolCall['input']; notice: string }) {
    if (writing.current) return;
    writing.current = true; setBusy(true); setStatus('');
    const signal = lifecycle.current?.signal;
    try {
      const value = await call({ ...props, name, input, schema: mailDraft, signal });
      if (signal?.aborted) return;
      if (!value) { setStatus('Change could not be confirmed. Refresh before trying again.'); return; }
      setDrafts(rows => rows.map(row => row.draftId === value.draftId ? value : row));
      setStatus(notice);
      // Supersede any list read that began before this write was acknowledged.
      void load({ signal });
    } finally {
      writing.current = false;
      if (!signal?.aborted) setBusy(false);
    }
  }
  const edit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const row = drafts.find(item => item.draftId === selected);
    const fields = new FormData(event.currentTarget);
    const content = draftContent.safeParse({ recipient: fields.get('recipient') || null, subject: fields.get('subject'), body: fields.get('body') });
    if (!row || !content.success) return;
    void write({ name: 'om_email_draft_save', input: { ...content.data, edit: { draftId: row.draftId, revision: row.revision } }, notice: 'Unsent draft saved.' });
  };
  const cancel = () => {
    const row = drafts.find(item => item.draftId === selected);
    if (row) void write({ name: 'om_email_review_cancel', input: { draftId: row.draftId, revision: row.revision }, notice: 'Email review cancelled.' });
  };
  return { hasMoreDrafts: morePages.mail, hasMorePosts: morePages.social,
    loadMoreDrafts: () => load({ signal: lifecycle.current?.signal, more: 'mail' }),
    loadMorePosts: () => load({ signal: lifecycle.current?.signal, more: 'social' }),
    drafts, posts: posts.filter(post => post.image), cards, status, error, refresh, edit, cancel, busy,
    draft: drafts.find(row => row.draftId === selected),
    select: (event: MouseEvent<HTMLButtonElement>) => { setSelected(event.currentTarget.value); setStatus(''); },
    candidate: props.mail.settings?.candidates.find(row => row.status === 'not_connected'),
  };
}

export function findReviewCard({ cards, id }: { cards: readonly ConfirmationCard[]; id?: string }) {
  return cards.find(card => card.cardId === id);
}

export function formatReviewTime({ scheduledAt, timeZone, locale }: { scheduledAt: number; timeZone: string; locale: string }): string {
  try { return formatDateTime({ value: scheduledAt, locale, timeZone }); }
  catch { /* UTC preserves the scheduled instant for unsupported time zones. */ return new Date(scheduledAt).toISOString(); }
}
