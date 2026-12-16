import { useT } from '@jini-ai/ui';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { leadDisplaySchema, leadStageRequestSchema } from '../../../shared/api/validation.js';
import { filterList, useListFilter } from '../../../shared/ui/index.js';
import type { FilterableItem, ListFilterOption } from '../../../shared/ui/index.js';
import { tagLink, useInboxFilters } from './inbox-filters.js';
import { readLeadEntry } from './lead-entry.js';
import type { LeadDisplay } from '../../../shared/api/validation.js';

export type LeadsProps = { api: StudioApiPort; runtime: StudioRuntime };
const taggedLead = leadDisplaySchema.extend({ tags: z.array(z.string().min(1).max(64)).max(32).optional() });
const inboxSchema = z.strictObject({ items: z.array(taggedLead).max(50), cursor: idSchema.nullable() });
type InboxLead = z.infer<typeof taggedLead>;
const stageLabels: Readonly<Record<string, string>> = { new: 'New', qualified: 'Qualified', won: 'Won', disqualified: 'Disqualified', spam: 'Spam' };

function leadFields(input: { item: InboxLead }): FilterableItem {
  return { status: input.item.stage, text: [input.item.manual?.name ?? '', input.item.source.kind, ...(input.item.tags ?? [])] };
}
/** Filter choices mirror the five server stages that this page actually received. */
function stageOptions(required: { items: readonly InboxLead[]; t: ReturnType<typeof useT> }): readonly ListFilterOption[] {
  const seen = new Set<string>();
  const options: ListFilterOption[] = [];
  for (const lead of required.items) {
    if (seen.has(lead.stage)) continue;
    seen.add(lead.stage);
    options.push({ value: lead.stage, label: required.t(stageLabels[lead.stage] ?? lead.stage) });
  }
  return options;
}

/** One first-page read; the existing HTTP adapter owns deadlines and bounded response reading.
 * Input/output schemas reject malformed tool data before it enters state. No polling or retries. */
async function readInbox(required: LeadsProps & { signal: AbortSignal; filters: ReturnType<typeof useInboxFilters> }) {
  const { campaign, createdAt, leadId, tag } = required.filters;
  const result = await required.api.tool?.({ call: { name: 'om_leads_list', operationId: required.runtime.ids.next({}),
    input: { query: { page: { limit: 50 }, ...(campaign ? { campaign } : {}), ...(createdAt ? { createdAt } : {}), ...(leadId ? { leadId } : {}), ...(tag ? { tag } : {}) } } }, signal: required.signal });
  if (!result?.ok || result.value.status !== 'completed') return null;
  const parsed = inboxSchema.safeParse(result.value.output);
  return parsed.success ? parsed.data.items : null;
}

/** Inbox state and owner changes, with one active action and cancellation on unmount.
 * Conflicts reread; failed writes are never repeated. O(n) state updates, n <=50.
 * @example useLeads({ api, runtime }) */
export function useLeads(required: LeadsProps) {
  const t = useT();
  const { api, runtime } = required;
  const filters = useInboxFilters();
  const filter = useListFilter();
  const [items, setItems] = useState<z.infer<typeof taggedLead>[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    setItems([]); setBusy(true); setError('');
    void load({ signal: controller.signal });
    return () => { controller.abort(); active.current = null; };
  }, [api, runtime, filters.key]);

  /** Read failure stays visible; a cancelled or obsolete mount never updates state. */
  async function load(input: { signal: AbortSignal }) {
    try {
      const leads = await readInbox({ api, runtime, filters, ...input });
      if (input.signal.aborted) return false;
      if (leads === null) { setError('Lead inbox unavailable.'); return false; }
      setItems(leads);
      return true;
    } catch { if (!input.signal.aborted) setError('Lead inbox unavailable.'); return false; }
    finally { if (!input.signal.aborted) setBusy(false); }
  }

  /** Compare-and-set the displayed revision once; a conflict reloads authoritative rows. */
  async function change(input: { lead: LeadDisplay; to: string }) {
    const controller = active.current;
    if (busy || !controller || controller.signal.aborted) return;
    const request = leadStageRequestSchema.safeParse({ leadId: input.lead.leadId, to: input.to,
      expectedRevision: input.lead.revision, changeId: runtime.ids.next({}) });
    if (!request.success) return;
    setBusy(true); setError('');
    const result = await api.setLeadStage?.({ request: request.data, signal: controller.signal }).catch(() => null);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result?.ok) { setItems(current => current.map(lead => lead.leadId === result.value.leadId ? { ...lead, ...result.value } : lead)); return; }
    if (result && result.error.code === 'conflict') {
      setBusy(true);
      const refreshed = await load({ signal: controller.signal });
      if (refreshed) setError('This lead changed. The inbox has been refreshed.');
      return;
    }
    setError('Could not change the lead stage. Refresh before trying again.');
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const controller = active.current;
    if (busy || !controller || controller.signal.aborted) return;
    const form = event.currentTarget;
    const parsed = readLeadEntry({ form });
    const failure = 'Could not add lead. Check the details and try again.';
    if (!parsed.success) { setError(failure); return; }
    setBusy(true); setError('');
    const result = await api.tool?.({ call: { name: 'om_leads_add', operationId: runtime.ids.next({}), input: parsed.data },
      signal: controller.signal }).catch(() => null);
    if (controller.signal.aborted) return;
    if (!result?.ok || result.value.status !== 'completed') { setError(failure); setBusy(false); return; }
    form.reset();
    await load({ signal: controller.signal });
  }

  function filterTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const tag = String(new FormData(event.currentTarget).get('tag') ?? '').trim();
    window.location.hash = tag ? tagLink({ tag }) : '#activity?tab=leads';
  }
  const visible = filterList({ items, query: filter.query, status: filter.status, fieldsOf: leadFields });
  const rows = visible.map(lead => ({ lead, tagLinks: (lead.tags ?? []).map(tag => ({ tag, href: tagLink({ tag }) })), disabled: busy || lead.erased,
    onChange: (event: ChangeEvent<HTMLSelectElement>) => { void change({ lead, to: event.target.value }); } }));
  return { rows, add, busy, filter, filterTag, stageOptions: stageOptions({ items, t }), empty: items.length === 0,
    tag: filters.tag, scoped: !!(filters.leadId || filters.tag || filters.campaign), error: error && t(error) };
}
export type LeadRowProps = ReturnType<typeof useLeads>['rows'][number];
