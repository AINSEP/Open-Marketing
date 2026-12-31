import { readToolRows } from '../../../shared/api/tool-pages.js';
/** Audience: contacts and leads in one list, with search, saved segments, a detail panel with tag
 * editing, and sending a segment to an ad-platform custom audience (owner-approved on the server). */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAudienceEmails } from './audience-emails.hooks.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { leadDisplaySchema } from '../../../shared/api/validation.js';

export type AudienceProps = { api: StudioApiPort; runtime: StudioRuntime };
const tags = z.array(z.string().min(1).max(64)).max(32);
const leadSchema = leadDisplaySchema.extend({ subjectId: idSchema.nullable().optional(), tags: tags.optional() });
const leadPage = z.object({ items: z.array(leadSchema).max(100), cursor: idSchema.nullable() });
const contactPage = z.object({ items: z.array(z.object({ subjectId: idSchema, createdAt: z.number().int().nonnegative() })).max(100), cursor: z.string().nullable() });
export const segmentSchema = z.object({ segmentId: idSchema, revision: z.number().int().positive(), name: z.string().min(1).max(120), rules: z.record(z.string(), z.unknown()) });
const segmentPage = z.object({ items: z.array(segmentSchema).max(100), cursor: idSchema.nullable() });
const membersSchema = z.object({ items: z.array(z.object({ leadId: idSchema })).max(500), truncated: z.boolean() });
const tagReceipt = z.object({ changeId: idSchema, tag: z.string(), changed: z.number().int().nonnegative() });
const sendReceipt = z.object({ accepted: z.number().int(), unknown: z.number().int(), not_permitted: z.number().int(), no_email: z.number().int(), failed: z.number().int() });
const deletedSegment = z.object({ segmentId: idSchema, deleted: z.literal(true) });

export type AudienceLead = z.infer<typeof leadSchema>;
export type Segment = z.infer<typeof segmentSchema>;
/** One row per person: a lead, or a contact that has no lead in the current view. */
export type AudienceRow = { kind: 'lead'; id: string; lead: AudienceLead } | { kind: 'contact'; id: string; createdAt: number };
type Snapshot = { leads: AudienceLead[]; contacts: z.infer<typeof contactPage>['items']; segments: Segment[] };
const emptySnapshot: Snapshot = { leads: [], contacts: [], segments: [] };
type Filters = { query: string; segmentId: string };

type ToolInput = Parameters<NonNullable<StudioApiPort['tool']>>[0]['call']['input'];
type AudienceToolName = 'om_leads_list' | 'om_contacts_list' | 'om_audience_segments_list' | 'om_audience_segment_members' | 'om_leads_tag_add' | 'om_leads_tag_remove' | 'om_audience_segment_save';
async function call<T>(required: AudienceProps & { name: AudienceToolName; input: ToolInput; schema: z.ZodType<T>; signal: AbortSignal }): Promise<T | null> {
  const result = await required.api.tool?.({ call: { name: required.name, operationId: required.runtime.ids.next({}), input: required.input }, signal: required.signal }).catch(() => { /* The caller displays the unavailable audience data state. */ return null; });
  if (!result?.ok || result.value.status !== 'completed') return null;
  const parsed = required.schema.safeParse(result.value.output);
  return parsed.success ? parsed.data : null;
}

type AudienceRead = AudienceProps & { filters: Filters; signal: AbortSignal };

/** Apply membership before the visible row limit, including when a search narrows the lead pages. */
async function readLeads(required: AudienceRead) {
  const { segmentId, query } = required.filters;
  const members = segmentId ? await call({ ...required, name: 'om_audience_segment_members', input: { segmentId, limit: 500 }, schema: membersSchema }) : null;
  if (segmentId && !members) return null;
  const ids = members ? new Set(members.items.map(item => item.leadId)) : null;
  return readToolRows<AudienceLead>({ count: Math.min(100, ids?.size ?? 100), signal: required.signal,
    matches: ({ row }) => !ids || ids.has(row.leadId),
    read: cursor => call({ ...required, name: 'om_leads_list', schema: leadPage,
      input: { query: { page: { limit: 100, ...cursor }, ...(query ? { query } : {}) } } }) });
}

async function readAudience(required: AudienceRead): Promise<Snapshot | null> {
  const [leads, contacts, segments] = await Promise.all([
    readLeads(required),
    call({ ...required, name: 'om_contacts_list', input: { page: { limit: 100 } }, schema: contactPage }),
    readToolRows({ count: 100, signal: required.signal, read: cursor =>
      call({ ...required, name: 'om_audience_segments_list', input: { limit: 100, ...cursor }, schema: segmentPage }) }),
  ]);
  if (!leads || !contacts || !segments) return null;
  return { leads, contacts: contacts.items, segments };
}

/** Contacts appear only in the unfiltered view, and only when none of the listed leads belongs to them. */
export function audienceRows(required: { snapshot: Snapshot; filtered: boolean }): AudienceRow[] {
  const rows: AudienceRow[] = required.snapshot.leads.map(lead => ({ kind: 'lead', id: lead.leadId, lead }));
  if (required.filtered) return rows;
  const linked = new Set(required.snapshot.leads.map(lead => lead.subjectId));
  return [...rows, ...required.snapshot.contacts.filter(contact => !linked.has(contact.subjectId)).map(contact => ({ kind: 'contact' as const, id: contact.subjectId, createdAt: contact.createdAt }))];
}

function subjectId({ row }: { row: AudienceRow }) {
  return row.kind === 'contact' ? row.id : row.lead.subjectId;
}

function tableSubjectIds({ rows }: { rows: AudienceRow[] }): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = subjectId({ row });
    if (id) ids.add(id);
  }
  return [...ids];
}

function field({ form, name }: { form: HTMLFormElement; name: string }): string {
  return String(new FormData(form).get(name) ?? '').trim();
}
/** Only the filters that were filled in; the current search text is one of them. */
function segmentRules({ form, query }: { form: HTMLFormElement; query: string }) {
  const stage = field({ form, name: 'stage' });
  const tag = field({ form, name: 'tag' });
  const days = field({ form, name: 'days' });
  return { ...(query ? { query } : {}), ...(stage ? { stage } : {}), ...(tag ? { tags: [tag] } : {}), ...(days ? { createdWithinDays: Number(days) } : {}) };
}
const stageCopy = { new: 'New', qualified: 'Qualified', won: 'Won', disqualified: 'Disqualified', spam: 'Spam' } as const;

/** Display rows with bound handlers; the page renders them without defining functions. */
function rowView({ row, select, bySubject }: { row: AudienceRow; select: (input: { id: string }) => void; bySubject: ReturnType<typeof useAudienceEmails>['bySubject'] }) {
  const key = row.kind + ':' + row.id;
  const onSelect = () => select({ id: key });
  const id = subjectId({ row });
  const email = bySubject ? bySubject.get(id ?? '') ?? null : undefined;
  if (row.kind === 'contact') return { key, id: row.id, email, kind: row.kind, name: null, source: '', stage: null, tags: [], added: row.createdAt, onSelect };
  const { lead } = row;
  return { key, id: row.id, email, kind: row.kind, name: lead.manual?.name ?? null, source: lead.manual?.source ?? '', stage: stageCopy[lead.stage],
    tags: (lead.tags ?? []).map(tag => ({ tag })), added: lead.createdAt, onSelect };
}
export type AudienceRowView = ReturnType<typeof rowView>;

type Selection = { id: string };

export function useDetailHeading({ selection, visible }: { selection: Selection | null; visible: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!visible || !selection) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'start' });
  }, [selection, visible]);
  return heading;
}

/** @example const audience = useAudience({ api, runtime }) */
export function useAudience(required: AudienceProps) {
  const { api, runtime } = required;
  const [filters, setFilters] = useState<Filters>({ query: '', segmentId: '' });
  const [loaded, setSnapshot] = useState<Snapshot | null>(null);
  const snapshot = loaded ?? emptySnapshot;
  const [selected, setSelected] = useState<Selection | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ accepted: number; skipped: number } | null>(null);
  const active = useRef<AbortController | null>(null);
  const operation = useAddonOperation({ api, runtime });
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    void load({ signal: controller.signal });
    return () => { controller.abort(); active.current = null; };
  }, [api, runtime, filters.query, filters.segmentId]);

  async function load(input: { signal: AbortSignal; retry?: boolean }) {
    setBusy(true); if (!input.retry) setError('');
    const next = await readAudience({ api, runtime, filters, signal: input.signal });
    if (input.signal.aborted) return;
    setBusy(false);
    if (next) { setSnapshot(next); setError(''); } else setError('Audience unavailable.');
  }
  const retry = async () => { if (active.current && !busy) await load({ signal: active.current.signal, retry: true }); };
  async function changeTag(input: { lead: AudienceLead; tag: string; present: boolean }) {
    const controller = active.current;
    if (busy || !controller || !input.tag) return false;
    setBusy(true); setError('');
    const receipt = await call({ api, runtime, name: input.present ? 'om_leads_tag_add' : 'om_leads_tag_remove', input: { leadIds: [input.lead.leadId], tag: input.tag, changeId: runtime.ids.next({}) },
      schema: tagReceipt, signal: controller.signal });
    if (controller.signal.aborted) return false;
    if (!receipt) { setBusy(false); setError('Could not change the tag.'); return false; }
    await load({ signal: controller.signal });
    return true;
  }
  function addTag({ event, lead }: { event: FormEvent<HTMLFormElement>; lead: AudienceLead }) {
    event.preventDefault();
    const form = event.currentTarget;
    const tag = field({ form, name: 'tag' });
    void changeTag({ lead, tag, present: true }).then(saved => {
      if (saved && field({ form, name: 'tag' }) === tag) form.reset();
    });
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = field({ form: event.currentTarget, name: 'query' });
    setFilters(current => ({ ...current, query }));
  }
  function chooseSegment(event: ChangeEvent<HTMLSelectElement>) {
    const segmentId = event.currentTarget.value;
    setFilters(current => ({ ...current, segmentId }));
  }
  async function send({ event, segment }: { event: FormEvent<HTMLFormElement>; segment: Segment }) {
    event.preventDefault();
    const form = event.currentTarget;
    const [pluginId, connectionId, accountId, audienceId] = ['pluginId', 'connectionId', 'accountId', 'audienceId'].map(name => field({ form, name }));
    const input = { segmentId: segment.segmentId, pluginId, connectionId, accountId, audienceId };
    setNotice(null); setError('');
    const result = await operation.run({ name: 'om_audience_segment_send', input, schema: sendReceipt });
    if (!result.ok) { setError('Could not send this segment.'); return; }
    setNotice({ accepted: result.value.accepted, skipped: result.value.not_permitted + result.value.no_email + result.value.failed + result.value.unknown });
  }
  async function saveSegment({ event }: { event: FormEvent<HTMLFormElement> }) {
    event.preventDefault();
    const form = event.currentTarget;
    const controller = active.current;
    if (busy || !controller) return;
    setBusy(true); setError('');
    const saved = await call({ api, runtime, name: 'om_audience_segment_save', input: { name: field({ form, name: 'name' }), rules: segmentRules({ form, query: filters.query }) },
      schema: segmentSchema, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!saved) { setBusy(false); setError('Could not save this segment. Add at least one filter.'); return; }
    form.reset();
    // Choosing the new segment reloads the list with it.
    setFilters(current => ({ ...current, segmentId: saved.segmentId }));
  }
  async function removeSegment({ segment }: { segment: Segment }) {
    const result = await operation.run({ name: 'om_audience_segment_delete', input: { segmentId: segment.segmentId, revision: segment.revision }, schema: deletedSegment });
    if (!result.ok) { setError('Could not delete this segment.'); return; }
    setFilters(current => ({ ...current, segmentId: '' }));
  }
  const filtered = Boolean(filters.query || filters.segmentId);
  const rows = useMemo(() => audienceRows({ snapshot, filtered }), [snapshot, filtered]);
  const subjectIds = useMemo(() => tableSubjectIds({ rows }), [rows]);
  const emails = useAudienceEmails({ ...required, subjectIds, loaded: loaded !== null });
  const segment = snapshot.segments.find(item => item.segmentId === filters.segmentId) ?? null;
  const chosen = rows.find(row => row.kind + ':' + row.id === selected?.id);
  const lead = chosen?.kind === 'lead' ? chosen.lead : null;
  const detail = lead && { name: lead.manual?.name ?? null, source: lead.manual?.source ?? null,
    tags: (lead.tags ?? []).map(tag => ({ tag, onRemove: () => void changeTag({ lead, tag, present: false }) })),
    onAddTag: (event: FormEvent<HTMLFormElement>) => addTag({ event, lead }) };
  const actions = segment && { name: segment.name, onSend: (event: FormEvent<HTMLFormElement>) => void send({ event, segment }), onDelete: () => void removeSegment({ segment }) };
  return { emails, rows: rows.map(row => rowView({ row, select: setSelected, bySubject: emails.bySubject })), segments: snapshot.segments, actions, detail, contact: chosen?.kind === 'contact' ? chosen : null, filters, initialLoading: !loaded && busy, selection: selected,
    busy: busy || operation.waiting, error, retry: error === 'Audience unavailable.' ? retry : null, notice, search, chooseSegment,
    onSaveSegment: (event: FormEvent<HTMLFormElement>) => void saveSegment({ event }) };
}
