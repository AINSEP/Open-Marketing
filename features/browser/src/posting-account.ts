import { postingAccountSchema } from "@open-marketing/contracts";
import type { BrowserCommit, CallContext, CallOptions, Outcome, PostingAccount } from "@open-marketing/contracts";
import { z } from "zod";

type Site = { context: CallContext; origin: string };
export interface PostingAccountsPort {
  get(required: Site, options?: CallOptions): Promise<Outcome<PostingAccount | null>>;
  /** Preserve the first owner-confirmed account, even when two cards are answered together. */
  saveFirst(required: Site & { account: PostingAccount }, options?: CallOptions): Promise<Outcome<void>>;
}

export const postingReviewSchema = z.strictObject({ origin: z.url(), observed: postingAccountSchema, expected: postingAccountSchema.nullable() });
export type PostingReview = z.infer<typeof postingReviewSchema>;
export const postingApprovalNeeded: Outcome<never> = { ok: false, error: { code: "forbidden",
  message: "Get approval for this exact post before clicking.", retryable: false } };

function handle({ account }: { account: PostingAccount }): string { return account.handle.trim().replace(/^@/, "").trim().toLowerCase(); }

function accountName({ account }: { account: PostingAccount }): string {
  return account.label === account.handle ? account.handle : `${account.label} (${account.handle})`;
}

export function postingAccountRefusal({ origin, expected }: { origin: string; expected: PostingAccount | null }): Outcome<never> {
  const message = expected ? `Switch to ${accountName({ account: expected })} in Chrome, then tell me.`
    : `Open the account menu on ${new URL(origin).host} so I can see which account is signed in, then tell me.`;
  return { ok: false, error: { code: "forbidden", message, retryable: false } };
}

export function comparePostingAccount({ origin, observed, expected }: { origin: string; observed: PostingAccount | null; expected: PostingAccount | null }): Outcome<PostingReview> {
  const parsed = postingAccountSchema.safeParse(observed);
  if (!parsed.success || !handle({ account: parsed.data })) return postingAccountRefusal({ origin, expected });
  if (expected && handle({ account: expected }) !== handle({ account: parsed.data })) return postingAccountRefusal({ origin, expected });
  return { ok: true, value: { origin, observed: parsed.data, expected } };
}

export function postingReviewText({ origin, observed, expected }: PostingReview): string {
  const posting = `Posting as ${accountName({ account: observed })}`;
  return expected ? `${posting} · Expected ${accountName({ account: expected })}`
    : `${posting} · Is ${accountName({ account: observed })} the right account for ${new URL(origin).host}? Approving saves this account for next time.`;
}

export function needsPostingAccount({ request }: { request: BrowserCommit }): boolean {
  return ["post", "send", "publish", "spend"].includes(request.kind);
}

export function createPostingAccounts({ store }: { store: PostingAccountsPort }) {
  async function check({ context, origin, observed }: Site & { observed: PostingAccount | null }, options?: CallOptions): Promise<Outcome<PostingReview>> {
    const expected = await store.get({ context, origin }, options);
    return expected.ok ? comparePostingAccount({ origin, observed, expected: expected.value }) : expected;
  }
  async function confirm({ context, review }: { context: CallContext; review: PostingReview }, options?: CallOptions): Promise<Outcome<PostingReview>> {
    if (context.principal.kind !== "owner") return postingApprovalNeeded;
    const { origin, observed, expected } = review;
    if (!expected) {
      const saved = await store.saveFirst({ context, origin, account: observed }, options);
      if (!saved.ok) return saved;
    }
    return check({ context, origin, observed }, options);
  }
  return { check, confirm, expected: store.get };
}
