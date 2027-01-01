import { readToolPage, type ToolPage } from '../../../shared/api/tool-pages.js';
import { useEffect, useEffectEvent, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react';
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

const unavailable = 'Drafts or post reviews could not be loaded.';
const pendingStates = ['scheduled', 'awaiting_approval', 'publishing', 'processing'] as const;
export function isPendingPost<T extends { state: string }>(post: T): post is T & { state: typeof pendingStates[number] } {
  return pendingStates.some(pending => pending === post.state);
}

type ReviewPage<T> = ToolPage<T> & { cards?: ConfirmationCard[] };
type PageRequest<T> = { previous?: ToolPage<T>; count: number; signal: AbortSignal };

function useReviewList<T>({ read }: { read(request: PageRequest<T>): Promise<ReviewPage<T> | null> }) {
  const [result, setResult] = useState<{ page?: ReviewPage<T>; error: string }>({ error: '' });
  const revision = useRef(0);
  async function load({ signal, more = false }: { signal: AbortSignal; more?: boolean }) {
    const id = ++revision.current;
    const previous = more ? result.page : undefined;
    const count = more ? 20 : Math.max(20, result.page?.items.length ?? 0);
    const page = await read({ previous, count, signal });
    if (signal.aborted || id !== revision.current) return;
    setResult(current => page ? { page, error: '' } : { ...current, error: unavailable });
  }
  function replace({ map }: { map(input: { row: T }): T }) {
    setResult(current => current.page ? { ...current, page: { ...current.page, items: current.page.items.map(row => map({ row })) } } : current);
  }
  return { result, load, replace, hasMore: Boolean(result.page?.cursor), rows: result.page?.items ?? [] };
}

async function readSocial(props: Props, { previous, count, signal }: PageRequest<PostReview>) {
  const page = await readToolPage({ count, signal,
    read: input => call({ ...props, name: 'om_posts_list', input, schema: postPage, signal }) }, previous);
  if (!page || signal.aborted) return null;
  const cards = await Promise.all(page.items.map(post => readCard({ ...props, post, signal })));
  return { ...page, cards: cards.filter((card): card is ConfirmationCard => card !== null) };
}

export function useDraftsAndReviews(props: Props) {
  const mail = useReviewList<EmailDraft>({ read: ({ previous, count, signal }) => readToolPage({ count, signal,
    read: input => call({ ...props, name: 'om_email_drafts_list', input, schema: mailPage, signal }) }, previous) });
  const social = useReviewList<PostReview>({ read: request => readSocial(props, request) });
  const drafts = mail.rows;
  const posts = social.rows;
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lifecycle = useRef<AbortController | null>(null);
  const source = useMemo(() => ({ api: props.api, runtime: props.runtime }), [props.api, props.runtime]);
  const writing = useRef(false);

  function refresh() {
    const signal = lifecycle.current?.signal;
    if (!signal) return;
    void mail.load({ signal });
    void social.load({ signal });
  }
  const reload = useEffectEvent(refresh);
  useEffect(() => {
    const active = source.runtime.abort();
    lifecycle.current = active;
    reload();
    return () => active.abort();
  }, [source]);
  useEffect(() => {
    if (!social.result.page?.items.some(post => isPendingPost(post))) return;
    const timer = props.runtime.timers.schedule({ delayMs: 2_000, callback: () => reload() });
    return () => props.runtime.timers.cancel({ handle: timer });
  }, [social.result, props.runtime]);

  async function write({ name, input, notice }: { name: DraftWriteTool; input: ToolCall['input']; notice: string }) {
    if (writing.current) return;
    writing.current = true; setBusy(true); setStatus('');
    const signal = lifecycle.current?.signal;
    try {
      const value = await call({ ...props, name, input, schema: mailDraft, signal });
      if (signal?.aborted) return;
      if (!value) { setStatus('Change could not be confirmed. Refresh before trying again.'); return; }
      mail.replace({ map: ({ row }) => row.draftId === value.draftId ? value : row });
      setStatus(notice);
      // Supersede any list read that began before this write was acknowledged.
      refresh();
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
  const mailError = mail.result.error, socialError = social.result.error;
  const visible = posts.filter(post => post.image);
  return { emptyMail: !mailError && !drafts.length, emptySocial: !socialError && !visible.length,
    hasMoreDrafts: mail.hasMore, hasMorePosts: social.hasMore,
    loadMoreDrafts: () => lifecycle.current && mail.load({ signal: lifecycle.current.signal, more: true }),
    loadMorePosts: () => lifecycle.current && social.load({ signal: lifecycle.current.signal, more: true }),
    drafts, posts: visible, cards: social.result.page?.cards ?? [],
    status, mailError, socialError, error: mailError || socialError, refresh, edit, cancel, busy,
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
