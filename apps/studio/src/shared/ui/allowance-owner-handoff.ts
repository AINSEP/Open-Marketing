import { z } from 'zod';
import { epochSchema, moneySchema } from '@open-marketing/contracts';
import { frontmostModal, renderedOnPage } from './page-visibility.js';

export const allowanceOwnerHandoffHandle = 'allowance-owner-handoff';
export const allowanceOwnerProposalEvent = 'om:allowance-owner-proposal';
const proposalSchema = z.strictObject({ minorUnits: moneySchema.shape.minorUnits, revision: epochSchema });
export type AllowanceStage = { ok: true; status: 'awaiting_owner'; filled: typeof allowanceOwnerHandoffHandle }
  | { ok: false; error: { code: 'conflict' | 'unavailable' | 'invalid_input'; message: string } };
export type AllowanceOwnerProposal = z.infer<typeof proposalSchema> & { active(): boolean; accept(result: Promise<AllowanceStage>): void };

function parseProposal({ text }: { text: unknown }) {
  if (typeof text !== 'string' || text.length > 120) return;
  try { return proposalSchema.safeParse(JSON.parse(text)).data; } catch { /* Malformed proposals cannot be handed off for review. */ return undefined; }
}

function allowanceControl({ root }: { root: ParentNode }): HTMLElement | undefined {
  const controls = root.querySelectorAll<HTMLElement>('[data-agent-page="settings"] [data-generation-allowance]');
  const control = controls.length === 1 ? controls[0] : undefined;
  if (control && renderedOnPage({ element: control }) && !frontmostModal({ doc: control.ownerDocument })) return control;
}

/** One typed proposal to the owner form, never a DOM fill or a Save action. */
export async function stageAllowanceOwnerHandoff(required: { root: ParentNode; text: unknown; active(): boolean }, options?: { signal?: AbortSignal }): Promise<AllowanceStage> {
  const proposal = parseProposal(required);
  if (!proposal) return { ok: false, error: { code: 'invalid_input', message: 'Use only minorUnits and the observed revision.' } };
  const control = allowanceControl(required);
  const active = () => !options?.signal?.aborted && required.active() && allowanceControl(required) === control;
  const unavailable: AllowanceStage = { ok: false, error: { code: 'unavailable', message: 'Open Settings → Allowance in the attached Studio first.' } };
  if (!control || !active()) return unavailable;
  let accepted: Promise<AllowanceStage> | undefined;
  control.dispatchEvent(new CustomEvent<AllowanceOwnerProposal>(allowanceOwnerProposalEvent, {
    detail: { ...proposal, active, accept(result) { accepted = result; } },
  }));
  return accepted ?? unavailable;
}
