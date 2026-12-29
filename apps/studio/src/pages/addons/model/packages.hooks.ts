/** Package page state and native upload boundary; components contain markup only. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { openingPath, packageTree, skillFiles } from './package-tree.rules.js';
import { useFileDropzone, useI18n, useT } from '@jini-ai/ui';
import type { ReactNode } from 'react';
import type { OAuthVendorProps, useIntegrations, useMailProvider } from './integrations.hooks.js';
import { addonName } from './presentation.rules.js';
import type { ChangeEvent, MouseEvent, KeyboardEvent } from 'react';
import { addonUploadFailure, stageAddonArchive, stagePreparedAddon } from '../../../shared/api/addon-upload.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { addonPackageMaxBytes, addonZipExtension, addonSummarySchema, addonUninstallReceiptSchema, installAddonSchema } from '@open-marketing/contracts';
import type { AddonKind, AddonSummary, AddonPackageFiles, InstallAddon, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { readInstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import { goToRoute } from '../../../shared/ui/route-location.js';
import { useRereadFailedCatalog, useRetryRecoveredRead, type AddonReadConnection } from './read-recovery.hooks.js';

export interface PackagePageProps extends AddonReadConnection { api: StudioApiPort; runtime: StudioRuntime; kind: AddonKind; hasOtherSkills?: boolean; otherError?: string; retryOther?: () => void; onOpenChat?: () => void; reconnectVersion?: number; integrations?: ReturnType<typeof useIntegrations>; mail?: ReturnType<typeof useMailProvider>; modelProviderIds?: readonly string[] }
export interface PackageRowProps { connection?: OAuthVendorProps; connectionRows?: ReturnType<typeof useIntegrations>['rows']; connectionLogo?: ReactNode; connectionBadge?: ReactNode; connectionButton?: ReactNode; connectionDetails?: ReactNode; connectionExpanded?: boolean; addon: AddonSummary; busy: boolean; retryCatalog?(): void; setEnabled?(required: { addon: AddonSummary }): Promise<void>; uninstall?(required: { addon: AddonSummary }): Promise<void>; inspect(required: { addon: AddonSummary }): void }

/** Read native files only after count/aggregate bounds; the server owns format/root validation.
 * @example await packageUpload({ files: [...input.files], kind: 'plugin' });
 * @complexity O(b + f), b<=32 MiB, f<=4096; sequential reads avoid parallel copies of the upload.
 */
export async function packageUpload(required: { files: readonly File[]; kind: AddonKind }): Promise<Outcome<InstallAddon>> {
  if (!required.files.length || required.files.length > 4096 || required.files.reduce((total, file) => total + file.size, 0) > addonPackageMaxBytes) return addonUploadFailure();
  try {
    const first = required.files[0];
    if (required.files.length === 1 && !first.webkitRelativePath && /\.zip$/i.test(first.name)) {
      const upload = { kind: 'zip' as const, base64: base64({ bytes: new Uint8Array(await first.arrayBuffer()) }) };
      const parsed = installAddonSchema.safeParse({ kind: required.kind, upload });
      return parsed.success ? { ok: true, value: parsed.data } : addonUploadFailure();
    }
    const files = [];
    for (const file of required.files) files.push({ path: file.webkitRelativePath || file.name, base64: base64({ bytes: new Uint8Array(await file.arrayBuffer()) }) });
    const parsed = installAddonSchema.safeParse({ kind: required.kind, upload: { kind: 'files', files } });
    return parsed.success ? { ok: true, value: parsed.data } : addonUploadFailure();
  } catch { return addonUploadFailure(); }
}
/** Chunked native encoding avoids spreading a large upload into the JS argument stack. */
function base64(required: { bytes: Uint8Array }): string {
  const chunks = [];
  for (let offset = 0; offset < required.bytes.length; offset += 8192) chunks.push(String.fromCharCode(...required.bytes.subarray(offset, offset + 8192)));
  return btoa(chunks.join(''));
}

/** List one kind, install disabled, refresh after writes, and ignore detached read responses.
 * Writes are never retried; errors direct the owner to refresh before resubmitting.
 * @example usePackages({ api, runtime, kind: 'skill' });
 * @complexity <=100 rows/page; one upload plus one refresh per owner mutation.
 */
export function usePackages(required: PackagePageProps) {
  const { locale, t } = useI18n();
  const inspection = usePackageInspection({ ...required, revision: required.reconnectVersion });
  const operation = useAddonOperation(required);
  const [search, setSearch] = useState('');
  const changeSearch = (event: ChangeEvent<HTMLInputElement>): void => { setSearch(event.currentTarget.value); };
  const [accountType, setAccountType] = useState('');
  const changeAccountType = ({ value }: { value: string }): void => { setAccountType(value); };
  const [items, setItems] = useState<AddonSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [staged, setStaged] = useState<File[]>([]);
  const mounted = useRef(false);
  const readEpoch = useRef(0);
  const pageCursor = useRef<string | undefined>(undefined);
  const reading = useRef(false);
  const lock = useRef(false);
  const reactivationPending = useRef(false);
  const load = async (input: { cursor?: string; signal?: AbortSignal; preserveOrder?: boolean } = {}): Promise<void> => {
    const epoch = ++readEpoch.current;
    const current = () => mounted.current && !input.signal?.aborted && epoch === readEpoch.current;
    reading.current = true; setLoading(true);
    try {
      const result = await readInstalledAddons({ api: required.api, kind: required.kind, cursor: input.cursor, signal: input.signal });
      if (!current()) return;
      if (!result.ok) { setReadError(result.error.message); return; }
      setReadError('');
      pageCursor.current = input.cursor;
      setItems(previous => orderPackages({ items: result.value.items, previous: input.preserveOrder ? previous : [] })); setCursor(result.value.cursor);
    } catch { if (current()) setReadError('Add-ons could not be loaded.'); }
    finally { if (current()) { reading.current = false; setLoading(false); } }
  };
  useEffect(() => {
    mounted.current = true;
    pageCursor.current = undefined;
    const controller = required.runtime.abort();
    setError(''); void load({ signal: controller.signal, preserveOrder: true });
    const reactivate = (): void => {
      if (document.visibilityState !== 'visible') return;
      if (lock.current) { reactivationPending.current = true; return; }
      if (reading.current) return;
      setError('');
      void load({ cursor: pageCursor.current, signal: controller.signal, preserveOrder: true });
    };
    document.addEventListener('visibilitychange', reactivate);
    return () => {
      mounted.current = false; readEpoch.current++; controller.abort();
      document.removeEventListener('visibilitychange', reactivate);
    };
  }, [required.api, required.kind, required.runtime, required.reconnectVersion]);
  useRetryRecoveredRead({ ...required, busy: loading || busy || lock.current, failed: !!readError,
    // As with manual refresh, the read epoch guards against unmount and superseding loads.
    retry() { void load({ cursor: pageCursor.current, preserveOrder: true }); },
  });
  /** Quiet read behind a Failed row: no loading state, and any newer read wins. */
  const reread = async (): Promise<void> => {
    const epoch = readEpoch.current;
    const result = await readInstalledAddons({ api: required.api, kind: required.kind, cursor: pageCursor.current });
    if (!result.ok || epoch !== readEpoch.current) return;
    setItems(previous => orderPackages({ items: result.value.items, previous })); setCursor(result.value.cursor);
  };
  useRereadFailedCatalog({ runtime: required.runtime, failed: items.some(addon => addon.catalogFailed), idle: !loading && !busy && !readError, reread });
  const mutate = async <T>(input: { run: () => Promise<Outcome<T>>; message: (input: { value: T }) => string }): Promise<void> => {
    if (lock.current || reading.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await input.run();
      if (!mounted.current) return;
      if (!result.ok) { setError(result.error.message); return; }
      setNotice(input.message({ value: result.value })); await load({ preserveOrder: true });
      reactivationPending.current = false; required.integrations?.refresh();
    } catch { if (mounted.current) setError('Response unavailable. Refresh before another submission.'); }
    finally {
      if (mounted.current && reactivationPending.current) await load({ cursor: pageCursor.current, preserveOrder: true });
      reactivationPending.current = false; lock.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const stageFiles = (input: { files: File[] }): void => { if (!lock.current) { setStaged(input.files); setError(''); setNotice(''); } };
  // Jini callback ABI supplies the flat file list.
  const drop = useFileDropzone({ onFiles: files => stageFiles({ files }) });
  const upload = (event: ChangeEvent<HTMLInputElement>): void => {
    stageFiles({ files: Array.from(event.currentTarget.files ?? []) }); event.currentTarget.value = '';
  };
  const install = (): void => { void mutate<AddonSummary>({ message: ({ value }) => value.enabled ? 'Installed and enabled.' : 'Installed disabled. Enable when you want to use it.', run: async () => {
    const request = await stagePackage({ ...required, files: staged });
    if (!request.ok) return request;
    const result = await operation.run({ name: 'addons_install', input: request.value, schema: addonSummarySchema });
    if (result.ok && mounted.current) setStaged([]);
    return result;
  } }); };
  const clearStage = (): void => { if (!lock.current) setStaged([]); };
  const addSkill = (): void => { goToRoute({ route: '/addons/skills?tab=add' }); };
  const setEnabled = (input: { addon: AddonSummary }): Promise<void> => mutate({ message: ({ value }) => value.enabled ? 'Enabled.' : 'Disabled.', run: () => operation.run({ name: 'addons_set_enabled', input: { kind: required.kind, id: input.addon.id, enabled: !input.addon.enabled }, schema: addonSummarySchema }) });
  const uninstall = (input: { addon: AddonSummary }): Promise<void> => mutate({ message: () => 'Uninstalled.', run: () => operation.run({ name: 'addons_uninstall', input: { kind: required.kind, id: input.addon.id }, schema: addonUninstallReceiptSchema }) });
  const refresh = (): void => { setError(''); void load(); required.integrations?.refresh(); if (required.otherError) required.retryOther?.(); };
  const next = (): void => { if (cursor) void load({ cursor }); };
  // parseDescriptorI18n belongs at the manifest boundary once package descriptions carry locale entries.
  const account = useHashSelection({ page: '/addons/agent-plugins', key: 'account' });
  const accountSetup = required.kind === 'agent-plugin' ? accountSetupView({ account, items }) : null;
  const accountItems = accountSetup?.items ?? items;
  const typeFilterable = !accountSetup && items.some(addon => addon.accountKinds?.length);
  const visible = byAccountType({ items: accountItems, type: typeFilterable ? accountType : '' }).map(addon => ({ ...addon, name: addonName(addon) }))
    .filter(addon => (addon.name + ' ' + addon.description + ' ' + addon.id).toLowerCase().includes(search.trim().toLowerCase()));
  return { inspection, operation, loading, staged, stagedLabel: stagedSummary({ files: staged, locale, t }), drop: { ...drop, dropReadError: drop.dropReadError && t(drop.dropReadError) }, install, clearStage, addSkill, search, changeSearch, typeFilterable, accountType, changeAccountType, items, accountSetup, accountItems, busy: busy || loading, error: t(error || readError), notice: t(notice), upload, setEnabled, uninstall, refresh, next, cursor, rows: visible.map(addon => ({ addon, connection: required.integrations?.pluginRows.find(row => row.pluginId === addon.id), connectionRows: required.integrations?.rows.filter(row => row.connection.pluginId === addon.id), busy: busy || loading, setEnabled, uninstall, retryCatalog: refresh, inspect: inspection.open })), folderAttributes: { webkitdirectory: '', directory: '' } };
}

/** An empty type keeps every package; 'other' means the package connects no account. */
function byAccountType({ items, type }: { items: readonly AddonSummary[]; type: string }): readonly AddonSummary[] {
  if (type === 'ad' || type === 'social') return items.filter(addon => addon.accountKinds?.includes(type));
  return type === 'other' ? items.filter(addon => !addon.accountKinds?.length) : items;
}
const accountLabels = { ad: 'Connect an ad account', social: 'Connect a social account', all: 'Connect an account' };
function accountSetupView({ account, items }: { account: string | null; items: readonly AddonSummary[] }) {
  if (account !== 'all' && account !== 'ad' && account !== 'social') return null;
  return { label: accountLabels[account], items: items.filter(addon => account === 'all' ? addon.accountKinds?.length : addon.accountKinds?.includes(account)) };
}
/** Picker ZIPs go straight to binary ingress. Folders keep their validated relative paths. */
async function stagePackage(required: PackagePageProps & { files: readonly File[] }): Promise<Outcome<unknown>> {
  const { attachments } = required.api;
  const [file] = required.files;
  const signal = required.runtime.abort().signal;
  if (attachments && required.files.length === 1 && !file.webkitRelativePath && addonZipExtension.test(file.name)) {
    return stageAddonArchive({ kind: required.kind, file, attachments, signal });
  }
  const request = await packageUpload(required);
  return request.ok ? stagePreparedAddon({ request: request.value, attachments, signal }) : request;
}

/** Sort fresh pages once; mutation refreshes retain existing positions and append new rows.
 * O(n log n) time/O(n) space for at most 100 rows from the existing list request.
 */
function orderPackages(required: { items: readonly AddonSummary[]; previous: readonly AddonSummary[] }): AddonSummary[] {
  const positions = new Map(required.previous.map((addon, index) => [addon.id, index]));
  return [...required.items].sort((a, b) =>
    (positions.get(a.id) ?? positions.size) - (positions.get(b.id) ?? positions.size)
    || Number(b.enabled) - Number(a.enabled)
    || addonName(a).localeCompare(addonName(b)));
}
/** A Manage link names one add-on: bring its row to the top, or its setup opens far below the screen. */
export function useShowNamedRow({ named }: { named: boolean }) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (named) row.current?.scrollIntoView?.({ block: 'start' }); }, [named]);
  return row;
}
/** React/native click wrappers bind one row, never define callbacks inside TSX. */
export function usePackageRow(required: PackageRowProps) {
  const [expanded, setExpanded] = useState(false);
  return { expanded, expand: () => setExpanded(value => !value), inspect: () => required.inspect({ addon: required.addon }),
    toggle: () => { void required.setEnabled?.({ addon: required.addon }); }, remove: () => { void required.uninstall?.({ addon: required.addon }); } };
}

/** One abortable read per selected package; closing or changing pages discards late responses. */
export interface InspectedSkill { id: string; title: string }

export function usePackageInspection(required: Pick<PackagePageProps, 'api' | 'runtime'> & { revision?: number }) {
  const t = useT();
  /* The named skill travels with its plugin, so one value says what is open. */
  const [addon, setAddon] = useState<(AddonSummary & { inspectedSkill?: InspectedSkill }) | null>(null);
  const [listing, setListing] = useState<AddonPackageFiles | null>(null);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState('');
  const [wrap, setWrap] = useState(true);
  const toggleWrap = (): void => { setWrap(value => !value); };
  const skill = addon?.inspectedSkill;
  const shown = useMemo(() => skill ? skillFiles({ files: listing?.files ?? [], skill: skill.id }) : listing?.files ?? [], [listing, skill]);
  const tree = useMemo(() => packageTree({ paths: shown.map(file => file.relativePath) }), [shown]);
  useEffect(() => {
    if (!addon) return;
    const controller = required.runtime.abort();
    setListing(null); setSelected(''); setStatus('Loading package files…');
    void readPackageFiles({ api: required.api, addon, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (!result.ok) { setStatus('Package files could not be loaded. Close and try again.'); return; }
      setListing(result.value); setSelected(openingPath({ files: addon.inspectedSkill ? skillFiles({ files: result.value.files, skill: addon.inspectedSkill.id }) : result.value.files })); setStatus('No visible package files.');
    });
    return () => controller.abort();
  }, [addon, required.api, required.runtime, required.revision]);
  /** Naming a skill shows that skill's folder alone, not the rest of its plugin. */
  const open = (input: { addon: AddonSummary }, options: { skill?: InspectedSkill } = {}): void => { setAddon({ ...input.addon, inspectedSkill: options.skill }); };
  const close = (): void => { setAddon(null); setListing(null); };
  const select = (event: MouseEvent<HTMLButtonElement>): void => { setSelected(event.currentTarget.value); };
  return { addon, listing, status: t(status), open, close, select, selected, skill, tree, wrap, toggleWrap, file: shown.find(file => file.relativePath === selected) };
}

/** Uses the authenticated API port; a host without inspection fails visibly. */
async function readPackageFiles(required: { api: StudioApiPort; addon: AddonSummary; signal: AbortSignal }): Promise<Outcome<AddonPackageFiles>> {
  const api = required.api.addons;
  try {
    if (api?.packageFiles) return await api.packageFiles({ query: { id: required.addon.id, kind: required.addon.kind }, signal: required.signal });
  } catch { /* A disconnected response has the same plain recovery as a failed read. */ }
  return { ok: false, error: { code: 'unavailable', message: 'Package files unavailable.', retryable: true } };
}

/** Supplies focus containment/restoration and agent handles missing from Jini's preview props. */
export function usePackageModal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const controls = ref.current?.querySelectorAll<HTMLButtonElement>('button');
    controls?.forEach((control, index) => {
      control.dataset.agentElement ??= 'addons-preview-' + index;
    });
    controls?.[0]?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return;
    const controls = ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    if (!controls?.length) return;
    const edge = event.shiftKey ? controls[0] : controls[controls.length - 1];
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
  };
  return { ref, keyDown };
}

/** Review labels are derived from native file metadata; bytes are read only after Install. */
function stagedSummary(required: { files: readonly File[]; locale: string; t: ReturnType<typeof useT> }): string {
  const first = required.files[0];
  if (!first) return '';
  const name = first.webkitRelativePath?.split('/')[0] || first.name;
  const bytes = required.files.reduce((total, file) => total + file.size, 0);
  const t = required.t;
  return t('{name} · {count} file(s) · {bytes} bytes', { name, count: required.files.length, bytes: bytes.toLocaleString(required.locale === 'en' ? undefined : required.locale) });
}
