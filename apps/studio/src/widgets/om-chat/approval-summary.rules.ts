import { approvalTitle, approvalTranslator, readApprovalCard, summaryMoney, trashReview, type ApprovalText } from '../../features/approve/index.js';
import { browserCommitSchema, moneySchema, postGuardName, postGuardSchema, postingAccountSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ResolveAddonName } from '../../shared/api/addon-display-name.js';

const fallback = approvalTranslator();

/** Summarize the frozen server review without rebuilding or changing its exact arguments. */
export function approvalSummary(required: { card: unknown; t?: ApprovalText; locale?: string; resolveName?: ResolveAddonName }) {
  const t = required.t ?? fallback;
  const parsed = readApprovalCard({ input: required.card });
  if (!parsed.ok) return { title: t('Approval unavailable'), description: t('The server card could not be validated.') };
  const args = parsed.value.arguments;
  const trash = trashReview({ args, t, locale: required.locale });
  if (trash) return trash;
  const browser = browserPost({ args, t }) ?? browserAction({ args, t });
  if (browser) return browser;
  const action = knownAction({ tool: args.tool });
  const input = inputFields.safeParse(args.input).data ?? args;
  const title = action ? t(action.title) : genericTitle({ classification: parsed.value.classification, t });
  const fields = summaryFields({ input, keys: action?.fields ?? ['brief', 'campaignId'], t, locale: required.locale });
  const plugin = typeof input.pluginId === 'string' ? required.resolveName?.({ id: input.pluginId }) : undefined;
  return { title, description: distinctText({ parts: [args.review, plugin, ...fields] }), generic: !action };
}

const inputFields = z.record(z.string(), z.unknown());
const actionTitles = new Map<string, { title: string; fields: readonly string[] }>([
  ['om_conversations_delete', { title: 'Delete this conversation?', fields: ['conversationId'] }],
  ['om_media_trash', { title: 'Move this media to Trash?', fields: ['assetId'] }],
  ['om_media_purge', { title: 'Delete this media permanently?', fields: ['assetId'] }],
  ['om_creative_generate', { title: 'Generate this creative?', fields: ['prompt', 'surface', 'model'] }],
]);

function knownAction({ tool }: { tool: unknown }) {
  return typeof tool === 'string' ? actionTitles.get(tool) : undefined;
}

function genericTitle({ classification, t }: { classification: Parameters<typeof approvalTitle>[0]['classification']; t: ApprovalText }) {
  return classification === 'write' ? t('Approve this action?') : approvalTitle({ classification, t });
}

/** Strings are text-only React content; the full frozen request stays in the shared card. */
function summaryFields({ input, keys, t, locale }: { input: Record<string, unknown>; keys: readonly string[]; t: ApprovalText; locale?: string }): unknown[] {
  const text = keys.map(key => input[key]);
  if (typeof input.count === 'number') text.push(t('Count: {count}', { count: new Intl.NumberFormat(locale ?? 'en').format(input.count) }));
  const money = moneySchema.safeParse(input.quotedCost ?? input.exposure);
  if (money.success) text.push(summaryMoney({ money: money.data, locale, t }));
  return text;
}

function distinctText({ parts }: { parts: readonly unknown[] }) {
  const text = parts.flatMap(value => typeof value === 'string' && value.trim() ? [value.trim()] : []);
  return [...new Set(text)].join(' · ');
}

const commitSummary = browserCommitSchema.pick({ kind: true, label: true, summary: true }).strip();
const commitTitles = new Map<string, string>([['delete', 'Delete in the browser?'], ['submit', 'Submit in the browser?'],
  ['script', 'Run a browser script?'], ['credential', 'Create or reveal a credential?']]);

function browserAction({ args, t }: { args: Record<string, unknown>; t: ApprovalText }) {
  if (args.tool !== 'om_browser_commit') return null;
  const parsed = commitSummary.safeParse(args.input);
  if (!parsed.success) return null;
  const { kind, label, summary } = parsed.data;
  const title = commitTitles.get(kind);
  if (!title) return null;
  const origin = z.url({ protocol: /^https?$/ }).safeParse(args.origin);
  return { title: t(title), description: distinctText({ parts: [args.review, summary, label, origin.success && origin.data] }) };
}

const draft = postGuardSchema.pick({ destination: true, content: true, media: true }).strip();
const browserCommit = z.object({ kind: z.enum(['post', 'publish', 'send', 'spend']), posting: draft, summary: browserCommitSchema.shape.summary.optional() });
const accountReview = z.object({ origin: z.url(), observed: postingAccountSchema, expected: postingAccountSchema.nullable() });
const browserTitles = { post: 'Post to {site} as {account}?', publish: 'Post to {site} as {account}?',
  send: 'Send on {site} as {account}?', spend: 'Approve spending on {site} as {account}?', native: 'Continue on {site} as {account}?' } as const;

function browserDraft({ args }: { args: Record<string, unknown> }) {
  if (args.tool === postGuardName) {
    const parsed = draft.safeParse(args.input);
    return parsed.success ? { kind: 'native' as const, ...parsed.data } : null;
  }
  if (args.tool !== 'om_browser_commit') return null;
  const parsed = browserCommit.safeParse(args.input);
  return parsed.success ? { kind: parsed.data.kind, summary: parsed.data.summary, ...parsed.data.posting } : null;
}

function browserPost({ args, t }: { args: Record<string, unknown>; t: ApprovalText }) {
  const post = browserDraft({ args });
  const review = accountReview.safeParse(args.posting);
  if (!post || !review.success) return null;
  const account = review.data.observed.handle;
  const host = new URL(review.data.origin).host;
  const accountCheck = review.data.expected ? t('Signed in as {account}, the account you saved.', { account })
    : t('Is {account} the right account? Approving saves it for next time.', { account });
  return {
    title: t(browserTitles[post.kind], { site: host === 'x.com' ? 'X' : host, account }),
    description: distinctText({ parts: ['summary' in post ? post.summary : undefined, accountCheck] }),
    content: post.content, media: post.media, destination: post.destination,
  };
}
