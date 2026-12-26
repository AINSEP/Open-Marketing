import { useT } from '@jini-ai/ui';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import { idSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { leadDisplaySchema, leadStageRequestSchema } from '../../../shared/api/validation.js';
import { tagLink, useInboxFilters } from './inbox-filters.js';
import { readLeadEntry } from './lead-entry.js';
import type { LeadDisplay } from '../../../shared/api/validation.js';
import { goToRoute } from '../../../shared/ui/route-location.js';

export type LeadsProps = { api: StudioApiPort; runtime: StudioRuntime };
const unread = 'Lead inbox unavailable.';
function inboxUnavailable(): Outcome<never> {
  return { ok: false, error: { code: 'unavailable', message: unread, retryable: true } };
}
const taggedLead = leadDisplaySchema.extend({ tags: z.array(z.string().min(1).max(64)).max(32).optional() });
const inboxSchema = z.strictObject({ items: z.array(taggedLead).max(50), cursor: idSchema.nullable() });

/** One first-page read; the existing HTTP adapter owns deadlines and bounded response reading.
 * Input/output schemas reject malformed tool data before it enters state. No polling or retries. */
async function readInbox(required: LeadsProps & { signal: AbortSignal; filters: ReturnType<typeof useInboxFilters> }) {
  const { campaign, createdAt, leadId, tag } = required.filters;
  const result = await required.api.tool?.({ call: { name: 'om_leads_list', operationId: required.runtime.ids.next({}),
    input: { query: { page: { limit: 50 }, ...(campaign ? { campaign } : {}), ...(createdAt ? { createdAt } : {}), ...(leadId ? { leadId } : {}), ...(tag ? { tag } : {}) } } }, signal: required.signal });
  if (result?.ok === false) return result;
  if (!result || result.value.status !== 'completed') return inboxUnavailable();
  const parsed = inboxSchema.safeParse(result.value.output);
  return parsed.success ? { ok: true as const, value: parsed.data.items } : inboxUnavailable();
}

/** Inbox state and owner changes, with one active action and cancellation on unmount.
 * Conflicts reread; failed writes are never repeated. O(n) state updates, n <=50.
 * @example useLeads({ api, runtime }) */
export function useLeads(required: LeadsProps) {
  const t = useT();
  const { api, runtime } = required;
  const filters = useInboxFilters();
  const [items, setItems] = useState<z.infer<typeof taggedLead>[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const pending = useRef(true);
  function setPending({ value }: { value: boolean }) {
    pending.current = value;
    setBusy(value);
  }
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    setItems([]); setBusy(true); setError('');
    void load({ signal: controller.signal });
    return () => { controller.abort(); active.current = null; };
  }, [api, runtime, filters.key]);

  /** Read failure stays visible; a cancelled or obsolete mount never updates state. */
  async function load(input: { signal: AbortSignal }) {
    pending.current = true;
    try {
      const leads = await readInbox({ api, runtime, filters, ...input });
      if (input.signal.aborted) return false;
      if (!leads.ok) {
        setReadFailed(true);
        setError(leads.error.message === unread ? unread : `${leads.error.message} (${leads.error.code})`);
        return false;
      }
      setReadFailed(false); setError(''); setItems(leads.value);
      return true;
    } catch { if (!input.signal.aborted) { setReadFailed(true); setError(unread); } return false; }
    finally { if (!input.signal.aborted) setPending({ value: false }); }
  }

  /** Reads the inbox again with the filters as they are. */
  async function retry() {
    const controller = active.current;
    if (pending.current || !controller) return;
    setPending({ value: true });
    await load({ signal: controller.signal });
  }

  /** Compare-and-set the displayed revision once; a conflict reloads authoritative rows. */
  async function change(input: { lead: LeadDisplay; to: string }) {
    const controller = active.current;
    if (pending.current || !controller || controller.signal.aborted) return;
    const request = leadStageRequestSchema.safeParse({ leadId: input.lead.leadId, to: input.to,
      expectedRevision: input.lead.revision, changeId: runtime.ids.next({}) });
    if (!request.success) return;
    setPending({ value: true }); setError('');
    const result = await api.setLeadStage?.({ request: request.data, signal: controller.signal }).catch(() => { /* The visible failure path handles a rejected stage change. */ return null; });
    if (controller.signal.aborted) return;
    if (result?.ok) { setPending({ value: false }); setItems(current => current.map(lead => lead.leadId === result.value.leadId ? { ...lead, ...result.value } : lead)); return; }
    if (result && result.error.code === 'conflict') {
      const refreshed = await load({ signal: controller.signal });
      if (refreshed) setError(`${result.error.message} (${result.error.code}) ${t('The inbox has been refreshed.')}`);
      return;
    }
    setPending({ value: false });
    setError(result ? `${result.error.message} (${result.error.code})` : 'Could not change the lead stage. Refresh before trying again.');
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const controller = active.current;
    if (pending.current || !controller || controller.signal.aborted) return;
    const form = event.currentTarget;
    const parsed = readLeadEntry({ form });
    const failure = 'Could not add lead. Check the details and try again.';
    if (!parsed.success) { setError(failure); return; }
    setPending({ value: true }); setError('');
    const result = await api.tool?.({ call: { name: 'om_leads_add', operationId: runtime.ids.next({}), input: parsed.data },
      signal: controller.signal }).catch(() => { /* The tool failure path handles a rejected request. */ return null; });
    if (controller.signal.aborted) return;
    if (!result?.ok || result.value.status !== 'completed') { setError(result?.ok === false ? `${result.error.message} (${result.error.code})` : failure); setPending({ value: false }); return; }
    form.reset();
    await load({ signal: controller.signal });
  }

  function filterTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const tag = String(new FormData(event.currentTarget).get('tag') ?? '').trim();
    goToRoute({ route: tag ? tagLink({ tag }) : '#activity?tab=leads' });
  }
  const rows = items.map(lead => ({ lead, tagLinks: (lead.tags ?? []).map(tag => ({ tag, href: tagLink({ tag }) })), disabled: busy,
    onChange: ({ value }: { value: string }) => { void change({ lead, to: value }); } }));
  return { rows, add, busy, filterTag, tag: filters.tag, scoped: !!(filters.leadId || filters.tag || filters.campaign), error: error && t(error), retry: readFailed ? retry : undefined };
}
export type LeadRowProps = ReturnType<typeof useLeads>['rows'][number];
