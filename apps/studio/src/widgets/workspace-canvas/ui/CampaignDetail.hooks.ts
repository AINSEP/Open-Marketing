import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useT } from '@jini-ai/ui';
import { z } from 'zod';
import { campaignEditReceiptSchema } from '@open-marketing/campaign-wire';
import { idSchema, type MediaItem } from '@open-marketing/contracts';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRow, StudioRuntime } from '../../../shared/api/index.js';
import { campaignHref, campaignsHref, editFields, objectives, updateInput, validTarget, type EditFields } from './CampaignDetail.rules.js';
import { knownCallToAction } from './ad-preview.rules.js';
import { currentRoute, goToRoute } from '../../../shared/ui/route-location.js';

type Props = { row: StudioRow; api: StudioApiPort; runtime: StudioRuntime; refresh(): void; startEditing?: boolean };
type Editor = { row: StudioRow; original: EditFields; fields: EditFields };
type AdField = 'creativeId' | 'destinationUrl' | 'headline' | 'primaryText' | 'description' | 'callToAction';
const stale = 'This campaign changed while you were editing. Reload the latest version before saving.';
const unknown = 'We couldn’t verify the change. Check status before trying again.';
const maybePaused = 'The pause may already have taken effect. It is safe to try again.';
/** `om_campaign_pause` receipt: paused only when the ad platform's readback says so. */
const pauseReceiptSchema = z.strictObject({ campaignId: idSchema, status: z.enum(['paused', 'unknown']), remoteCampaigns: z.int().min(1).max(100) });

export function useCampaignDetail({ row, api, runtime, refresh, startEditing }: Props) {
  const t = useT();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState('');
  const [status, setStatus] = useState('');
  const { isDirty } = studioAdminKit.hooks.useDirtyGuard({ current: editor?.fields, original: editor?.original ?? null }, { translate: t });
  const writes = studioAdminKit.hooks.useSerialWrites();
  const operation = useAddonOperation({ api, runtime });
  const images = useCampaignImages({ api, runtime, editing: editor !== null });
  const busy = operation.waiting;

  function close() { setEditor(null); setNotice(''); setStatus(''); }
  const discard = useCampaignDiscard({ dirty: isDirty, close, busy, id: row.id });

  function edit() {
    const fields = editFields({ row });
    setNotice('');
    setEditor({ row, original: fields, fields });
  }
  const editable = !row.deploymentOperationId && row.revision !== undefined && !!api.tool;
  useEffect(() => {
    if (!startEditing) return;
    goToRoute({ route: campaignHref(row) }, { replace: true });
    if (editable) {
      const fields = editFields({ row });
      setEditor({ row, original: fields, fields });
    }
  }, [startEditing, editable, row]);
  function change<K extends keyof EditFields>({ key }: { key: K }) {
    return ({ value }: { value: EditFields[K] }) => setEditor(old => old && { ...old, fields: { ...old.fields, [key]: value } });
  }
  function objective({ value }: { value: string }) {
    if (value === 'traffic' || value === 'leads' || value === 'sales') change({ key: 'objective' })({ value });
  }
  function changeAd({ index, key }: { index: number; key: AdField }) {
    return ({ value }: { value: string }) => {
      if (key === 'callToAction' && value && !knownCallToAction({ value })) return;
      setEditor(old => old && { ...old, fields: {
        ...old.fields, ads: old.fields.ads.map((ad, i) => i === index ? { ...ad, [key]: value.trim() ? value : undefined } : ad),
      } });
    };
  }
  function dateChange({ key }: { key: 'start' | 'end' }) {
    return (event: ChangeEvent<HTMLInputElement>) => change({ key })({ value: event.currentTarget.value });
  }
  function removeAd({ index }: { index: number }) {
    return () => setEditor(old => old && { ...old, fields: { ...old.fields, ads: old.fields.ads.filter((_, i) => i !== index) } });
  }
  function addAd() {
    if (editor && editor.fields.ads.length < 20) change({ key: 'ads' })({ value: [...editor.fields.ads, {}] });
  }
  async function command({ name, input }: { name: 'om_campaign_update' | 'om_campaign_duplicate' | 'om_campaign_delete'; input: unknown }) {
    if (busy) return;
    setNotice('');
    const result = await writes.run({ task: () => operation.run({ name, input, target: row.id, schema: campaignEditReceiptSchema }) });
    if (!result.ok) { setNotice(errorMessage({ code: result.error.code, message: result.error.message })); return; }
    close();
    refresh();
    if (name === 'om_campaign_duplicate' && currentRoute() === campaignHref(row)) goToRoute({ route: campaignHref({ id: result.value.campaignId }) });
    if (name === 'om_campaign_delete' && currentRoute() === campaignHref(row)) goToRoute({ route: campaignsHref });
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || !isDirty || busy) return;
    if (editor.row.revision !== row.revision) { setNotice(stale); return; }
    if (!validTarget(editor)) { setNotice('Check the target cost per lead before saving.'); return; }
    const input = updateInput(editor);
    if (!input) { setNotice('Check the name, dates, daily limit and links before saving.'); return; }
    void command({ name: 'om_campaign_update', input });
  }
  /** Pause a sent campaign at its ad platform. It only stops spending; turning it back on is the reviewed launch. */
  async function pause() {
    if (busy) return;
    setNotice(''); setStatus('');
    const result = await writes.run({ task: () => operation.run({ name: 'om_campaign_pause', input: { campaignId: row.id }, target: row.id, schema: pauseReceiptSchema }) });
    if (!result.ok) { setNotice(pauseFailure({ code: result.error.code, message: result.error.message })); return; }
    if (result.value.status === 'paused') setStatus('Paused at the ad platform.'); else setNotice(unknown);
    refresh();
  }
  function duplicate() { void command({ name: 'om_campaign_duplicate', input: { campaignId: row.id } }); }
  function remove() { void command({ name: 'om_campaign_delete', input: { campaignId: row.id, expectedRevision: row.revision } }); }

  const missing = row.missing?.length ? t('Missing: {items}', { items: row.missing.map(item => t(item)).join(', ') }) : '';
  const sent = !!row.deploymentOperationId && !!api.tool;
  return { editor, images, isDirty, busy, notice, status, missing, editable, sent, edit, change, objective, changeAd, dateChange, addAd, removeAd, save, discard,
    pause: () => { void pause(); }, sentActions: [{ id: 'duplicate', label: t('Duplicate'), onPress: duplicate }],
    objectiveOptions: Object.entries(objectives).map(([value, label]) => ({ value, label: t(label) })),
    actions: [{ id: 'duplicate', label: t('Duplicate'), onPress: duplicate }, { id: 'delete', label: t('Delete'), onPress: remove, attrs: { 'data-jini-variant': 'danger' } }],
  };
}

export function errorMessage({ code, message }: { code: string; message: string }) {
  if (code === 'cancelled') return 'No changes were made.';
  if (code === 'unavailable') return unknown;
  return message;
}

/** A stopped pause call may already have reached the ad platform, so it never says nothing changed. */
function pauseFailure({ code, message }: { code: string; message: string }) {
  return code === 'cancelled' || code === 'expired' ? maybePaused : errorMessage({ code, message });
}

function useCampaignImages({ api, runtime, editing }: Omit<Props, 'row' | 'refresh'> & { editing: boolean }) {
  const [items, setItems] = useState<MediaItem[]>([]);
  useEffect(() => {
    if (!editing || !api.media) return;
    const request = runtime.abort();
    void api.media.list({ status: 'active', signal: request.signal }).then(result => {
      if (result.ok && !request.signal.aborted) setItems(result.value.items.filter(item => item.contentType?.startsWith('image/')));
    }).catch(() => /* The campaign remains editable without optional image suggestions. */ undefined);
    return () => request.abort();
  }, [api, runtime, editing]);
  return items;
}

/** Guard in-app hash navigation with one discard dialog. The Jini dirty guard owns browser unload. */
export function useCampaignDiscard({ dirty, busy, id, close }: { dirty: boolean; busy: boolean; id: string; close(): void }) {
  const [destination, setDestination] = useState<string | null>(null);
  const here = campaignHref({ id });
  const confirmedHash = useRef<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    function linked(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const href = event.target instanceof Element ? event.target.closest('a[href^="#"]')?.getAttribute('href') : undefined;
      if (!href || href === here) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) setDestination(href);
    }
    function changed(event: HashChangeEvent) {
      const next = currentRoute();
      if (next === here || next === confirmedHash.current) return;
      goToRoute({ route: here }, { replace: true });
      event.stopImmediatePropagation();
      if (!busy) setDestination(next || campaignsHref);
    }
    window.addEventListener('hashchange', changed, true);
    document.addEventListener('click', linked, true);
    return () => {
      document.removeEventListener('click', linked, true);
      window.removeEventListener('hashchange', changed, true);
    };
  }, [busy, dirty, here]);

  function cancel() { if (dirty) setDestination(''); else close(); }
  function keep() { setDestination(null); }
  function confirm() {
    close();
    keep();
    if (destination) { confirmedHash.current = destination; goToRoute({ route: destination }); }
  }
  return { open: destination !== null, cancel, keep, confirm };
}

export function imageOptions({ items, selected, none }: { items: readonly MediaItem[]; selected?: string; none: string }) {
  const options = [{ value: '', label: none }, ...items.map(item => ({ value: item.id, label: item.title }))];
  if (selected && !options.some(item => item.value === selected)) options.push({ value: selected, label: selected });
  return options;
}
