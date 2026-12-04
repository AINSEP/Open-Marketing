/** Package page state and native upload boundary; components contain markup only. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { packageTree } from './package-tree.rules.js';
import { useFileDropzone, useI18n, useT } from '@jini-ai/ui';
import type { ReactNode } from 'react';
import type { OAuthVendorProps, useIntegrations, useMailProvider } from './integrations.hooks.js';
import { addonName } from './presentation.rules.js';
import type { ChangeEvent, MouseEvent, KeyboardEvent } from 'react';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { addonPackageMaxBytes, addonZipExtension, addonSummarySchema, addonUninstallReceiptSchema, boundedJsonSchema, installAddonSchema } from '@open-marketing/contracts';
import type { AddonKind, AddonSummary, AddonPackageFiles, InstallAddon, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useHashSelection } from '../../../shared/navigation/hash-selection.hooks.js';

export interface PackagePageProps { api: StudioApiPort; runtime: StudioRuntime; kind: AddonKind; onOpenChat?: () => void; reconnectVersion?: number; integrations?: ReturnType<typeof useIntegrations>; mail?: ReturnType<typeof useMailProvider> }
export interface PackageRowProps { connection?: OAuthVendorProps; connectionRows?: ReturnType<typeof useIntegrations>['rows']; connectionActions?: ReactNode; connectionDetails?: ReactNode; connectionExpanded?: boolean; addon: AddonSummary; busy: boolean; setEnabled(required: { addon: AddonSummary }): Promise<void>; uninstall(required: { addon: AddonSummary }): Promise<void>; inspect(required: { addon: AddonSummary }): void }

/** Read native files only after count/aggregate bounds; the server owns format/root validation.
 * @example await packageUpload({ files: [...input.files], kind: 'plugin' });
 * @complexity O(b + f), b<=32 MiB, f<=4096; sequential reads avoid parallel copies of the upload.
 */
export async function packageUpload(required: { files: readonly File[]; kind: AddonKind }): Promise<Outcome<InstallAddon>> {
  if (!required.files.length || required.files.length > 4096 || required.files.reduce((total, file) => total + file.size, 0) > addonPackageMaxBytes) return uploadFailure();
  try {
    const first = required.files[0];
    if (required.files.length === 1 && !first.webkitRelativePath && /\.zip$/i.test(first.name)) {
      const upload = { kind: 'zip' as const, base64: base64({ bytes: new Uint8Array(await first.arrayBuffer()) }) };
      const parsed = installAddonSchema.safeParse({ kind: required.kind, upload });
      return parsed.success ? { ok: true, value: parsed.data } : uploadFailure();
    }
    const files = [];
    for (const file of required.files) files.push({ path: file.webkitRelativePath || file.name, base64: base64({ bytes: new Uint8Array(await file.arrayBuffer()) }) });
    const parsed = installAddonSchema.safeParse({ kind: required.kind, upload: { kind: 'files', files } });
    return parsed.success ? { ok: true, value: parsed.data } : uploadFailure();
  } catch { return uploadFailure(); }
}
/** Chunked native encoding avoids spreading a large upload into the JS argument stack. */
function base64(required: { bytes: Uint8Array }): string {
  const chunks = [];
  for (let offset = 0; offset < required.bytes.length; offset += 8192) chunks.push(String.fromCharCode(...required.bytes.subarray(offset, offset + 8192)));
  return btoa(chunks.join(''));
}
function uploadFailure(): Outcome<never> { return { ok: false, error: { code: 'invalid_input', message: 'Choose a folder or ZIP up to 32 MiB and 4096 files.', retryable: false } }; }

/** List one kind, install disabled, refresh after writes, and ignore detached read responses.
 * Writes are never retried; errors direct the owner to refresh before resubmitting.
 * @example usePackages({ api, runtime, kind: 'skill' });
 * @complexity <=100 rows/page; one upload plus one refresh per owner mutation.
 */
export function usePackages(required: PackagePageProps) {
  const { locale, t } = useI18n();
  const inspection = usePackageInspection(required);
  const operation = useAddonOperation(required);
  const [search, setSearch] = useState('');
  const changeSearch = (event: ChangeEvent<HTMLInputElement>): void => { setSearch(event.currentTarget.value); };
  const [items, setItems] = useState<AddonSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [staged, setStaged] = useState<File[]>([]);
  const mounted = useRef(false);
  const readEpoch = useRef(0);
  const reading = useRef(false);
  const lock = useRef(false);
  const reactivationPending = useRef(false);
  const load = async (input: { cursor?: string; signal?: AbortSignal; preserveOrder?: boolean } = {}): Promise<void> => {
    const epoch = ++readEpoch.current;
    const current = () => mounted.current && !input.signal?.aborted && epoch === readEpoch.current;
    reading.current = true; setLoading(true);
    try {
      if (!required.api.addons) { setError('Add-ons are unavailable on this server.'); return; }
      const result = await required.api.addons.list({ query: { kind: required.kind, limit: 100, cursor: input.cursor }, signal: input.signal });
      if (!current()) return;
      if (!result.ok) { setError(result.error.message); return; }
      setItems(previous => orderPackages({ items: result.value.items, previous: input.preserveOrder ? previous : [] })); setCursor(result.value.cursor);
    } catch { if (current()) setError('Add-ons could not be loaded.'); }
    finally { if (current()) { reading.current = false; setLoading(false); } }
  };
  useEffect(() => {
    mounted.current = true;
    const controller = required.runtime.abort();
    setError(''); void load({ signal: controller.signal, preserveOrder: true });
    const reactivate = (): void => {
      if (document.visibilityState !== 'visible') return;
      if (lock.current) { reactivationPending.current = true; return; }
      setError('');
      void load({ signal: controller.signal, preserveOrder: true });
    };
    document.addEventListener('visibilitychange', reactivate);
    return () => {
      mounted.current = false; readEpoch.current++; controller.abort();
      document.removeEventListener('visibilitychange', reactivate);
    };
  }, [required.api, required.kind, required.runtime, required.reconnectVersion]);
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
      if (mounted.current && reactivationPending.current) await load({ preserveOrder: true });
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
  const install = (): void => { void mutate<AddonSummary>({ message: ({ value }) => value.enabled ? 'Already installed and enabled.' : 'Installed disabled. Enable when you want to use it.', run: async () => {
    const request = await stagePackage({ ...required, files: staged });
    if (!request.ok) return request;
    const result = await operation.run({ name: 'addons_install', input: request.value, schema: addonSummarySchema });
    if (result.ok && mounted.current) setStaged([]);
    return result;
  } }); };
  const clearStage = (): void => { if (!lock.current) setStaged([]); };
  const addSkill = (): void => { window.location.hash = '/addons/skills?tab=add'; };
  const setEnabled = (input: { addon: AddonSummary }): Promise<void> => mutate({ message: ({ value }) => value.enabled ? 'Enabled.' : 'Disabled.', run: () => operation.run({ name: 'addons_set_enabled', input: { kind: required.kind, id: input.addon.id, enabled: !input.addon.enabled }, schema: addonSummarySchema }) });
  const uninstall = (input: { addon: AddonSummary }): Promise<void> => mutate({ message: () => 'Uninstalled.', run: () => operation.run({ name: 'addons_uninstall', input: { kind: required.kind, id: input.addon.id }, schema: addonUninstallReceiptSchema }) });
  const refresh = (): void => { setError(''); void load(); required.integrations?.refresh(); };
  const next = (): void => { if (cursor) void load({ cursor }); };
  // parseDescriptorI18n belongs at the manifest boundary once package descriptions carry locale entries.
  const account = useHashSelection({ page: '/addons/agent-plugins', key: 'account' });
  const accountSetup = required.kind === 'agent-plugin' ? accountSetupView({ account, items }) : null;
  const accountItems = accountSetup?.items ?? items;
  const visible = accountItems.map(addon => ({ ...addon, name: addonName(addon) }))
    .filter(addon => (addon.name + ' ' + addon.description + ' ' + addon.id).toLowerCase().includes(search.trim().toLowerCase()));
  return { inspection, operation, loading, staged, stagedLabel: stagedSummary({ files: staged, locale, t }), drop: { ...drop, dropReadError: drop.dropReadError && t(drop.dropReadError) }, install, clearStage, addSkill, search, changeSearch, items, accountSetup, accountItems, busy: busy || loading, error: t(error), notice: t(notice), upload, setEnabled, uninstall, refresh, next, cursor, rows: visible.map(addon => ({ addon, connection: required.integrations?.pluginRows.find(row => row.pluginId === addon.id), connectionRows: required.integrations?.rows.filter(row => row.connection.pluginId === addon.id), busy: busy || loading, setEnabled, uninstall, inspect: inspection.open })), folderAttributes: { webkitdirectory: '', directory: '' } };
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
    const staged = await attachments.upload({ file, signal });
    return staged.ok ? packageReference({ kind: required.kind, id: staged.value.path, name: staged.value.name }) : staged;
  }
  const request = await packageUpload(required);
  if (!request.ok) return request;
  const { upload } = request.value;
  if (attachments?.uploadFolder && upload.kind === 'files') {
    const staged = await attachments.uploadFolder({ name: upload.files[0].path.split('/')[0], upload, signal });
    return staged.ok ? packageReference({ kind: required.kind, ...staged.value }) : staged;
  }
  return boundedJsonSchema.safeParse(request.value).success ? request : uploadFailure();
}
function packageReference(required: { kind: AddonKind; id: string; name: string }): Outcome<unknown> {
  return { ok: true, value: { kind: required.kind, upload: { kind: 'attachmentRef', ref: { id: required.id, name: required.name } } } };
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
/** React/native click wrappers bind one row, never define callbacks inside TSX. */
export function usePackageRow(required: PackageRowProps) {
  const [expanded, setExpanded] = useState(false);
  return { expanded, expand: () => setExpanded(value => !value), inspect: () => required.inspect({ addon: required.addon }),
    toggle: () => { void required.setEnabled({ addon: required.addon }); }, remove: () => { void required.uninstall({ addon: required.addon }); } };
}

/** One abortable read per selected package; closing or changing pages discards late responses. */
function usePackageInspection(required: PackagePageProps) {
  const t = useT();
  const [addon, setAddon] = useState<AddonSummary | null>(null);
  const [listing, setListing] = useState<AddonPackageFiles | null>(null);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState('');
  const [wrap, setWrap] = useState(true);
  const toggleWrap = (): void => { setWrap(value => !value); };
  const tree = useMemo(() => packageTree({ paths: listing?.files.map(file => file.relativePath) ?? [] }), [listing]);
  useEffect(() => {
    if (!addon) return;
    const controller = required.runtime.abort();
    setListing(null); setSelected(''); setStatus('Loading package files…');
    void readPackageFiles({ api: required.api, addon, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (!result.ok) { setStatus('Package files could not be loaded. Close and try again.'); return; }
      setListing(result.value); setSelected(result.value.files[0]?.relativePath ?? ''); setStatus('No visible package files.');
    });
    return () => controller.abort();
  }, [addon, required.api, required.runtime]);
  const open = (input: { addon: AddonSummary }): void => { setAddon(input.addon); };
  const close = (): void => { setAddon(null); setListing(null); };
  const select = (event: MouseEvent<HTMLButtonElement>): void => { setSelected(event.currentTarget.value); };
  return { addon, listing, status: t(status), open, close, select, selected, tree, wrap, toggleWrap, file: listing?.files.find(file => file.relativePath === selected) };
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
