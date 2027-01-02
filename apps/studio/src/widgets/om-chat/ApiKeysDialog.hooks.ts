import { useEffect, useRef, useState } from 'react';
import type { FocusEvent, FormEvent, KeyboardEvent } from 'react';
import { MIN_PLAUSIBLE_API_KEY_LENGTH } from '@jini-ai/ui';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import type { AddonSummary } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { cardFields, readCardForm } from '../../entities/integrations/index.js';
import { compareRows, readKeysCatalog, refreshKeyStatus, saveKey, settleKeysRow } from './api-keys.rules.js';
import type { KeyCard, KeysApi, KeysRow, KeysRowFailure, KeysRowResult } from './api-keys.rules.js';

export type UpdateKey = (row: KeyCard) => void;
export type FailedKeysRow = KeysRowFailure & { retry(): void };
export type KeysHost = { api: StudioApiPort; runtime: StudioRuntime };
type Catalog = { rows: KeysRow[]; failures: KeysRowFailure[]; pending: AddonSummary[]; message: string };
export const loadFailure = 'API keys could not be loaded.';
const loadingCatalog: Catalog = { rows: [], failures: [], pending: [], message: 'Loading API keys…' };

/** Catalog metadata renders first; each status read then settles its row in place. */
function catalogAfterRow(current: Catalog, { plugin, result }: { plugin: AddonSummary; result: KeysRowResult }): Catalog {
  const pending = current.pending.filter(item => item.id !== plugin.id);
  if (!result.ok) return { ...current, pending, failures: [...current.failures, { plugin, code: result.code }], message: '' };
  if (!result.row) return { ...current, pending };
  return { ...current, pending, rows: [...current.rows, result.row].sort(compareRows), message: '' };
}

function finishedCatalog(current: Catalog, { complete }: { complete: boolean }): Catalog {
  const hasRows = current.rows.length > 0 || current.failures.length > 0;
  const message = complete ? (hasRows ? '' : 'No enabled plugins need credentials.') : loadFailure;
  return { ...current, pending: [], message };
}

/** A failed row waits in place of its error while it is read again. Reading changes nothing, so it is safe to repeat. */
function catalogRetryingRow(current: Catalog, { plugin }: { plugin: AddonSummary }): Catalog {
  return { ...current, failures: current.failures.filter(item => item.plugin.id !== plugin.id), pending: [...current.pending, plugin] };
}

export function useApiKeysDialog(required: KeysHost & { close(): void }) {
  const modal = useNativeDialog({ open: true, title: '', onClose: required.close, className: 'om-keys-dialog', agentHandle: false });
  const [catalog, setCatalog] = useState<Catalog>(loadingCatalog);
  const [attempt, setAttempt] = useState(0);
  const open = useRef<AbortSignal | null>(null);
  useEffect(() => {
    const active = required.runtime.abort();
    open.current = active.signal;
    const addons = required.api.addons;
    if (!addons) { setCatalog({ ...loadingCatalog, message: loadFailure }); return; }
    setCatalog(loadingCatalog);
    const finish = ({ complete }: { complete: boolean }) => {
      if (active.signal.aborted) return;
      setCatalog(current => finishedCatalog(current, { complete }));
    };
    void readKeysCatalog({ addons, signal: active.signal }, {
      onCatalog({ plugins }) {
        setCatalog(current => ({ ...current, pending: plugins }));
      },
      onRow(row) {
        setCatalog(current => catalogAfterRow(current, row));
      },
    }).then(() => finish({ complete: true }), () => /* The dialog must distinguish an incomplete key inventory. */ finish({ complete: false }));
    return () => active.abort();
  }, [required.api, required.runtime, attempt]);
  const reload = () => setAttempt(current => current + 1);
  const retryRow = async (plugin: AddonSummary) => {
    const addons = required.api.addons;
    const signal = open.current;
    if (!addons || !signal) return;
    setCatalog(current => catalogRetryingRow(current, { plugin }));
    const result = await settleKeysRow({ addons, signal, plugin });
    if (!signal.aborted) setCatalog(current => catalogAfterRow(current, { plugin, result }));
  };
  const keyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, a[href], summary, select:enabled, textarea:enabled'))
      .filter(control => control.tabIndex >= 0 && !control.closest('[hidden], [aria-hidden="true"]') && !control.matches('details:not([open]) :not(summary)'));
    const edge = event.shiftKey ? elements[0] : elements.at(-1);
    if (!edge || edge !== event.currentTarget.ownerDocument.activeElement) return;
    event.preventDefault();
    (event.shiftKey ? elements.at(-1) : elements[0])?.focus();
  };
  const update: UpdateKey = updated => setCatalog(current => ({
    ...current, rows: current.rows.map(row => row.plugin.id === updated.card.pluginId
      ? { ...row, cards: row.cards.map(item => item.card.target === updated.card.target ? updated : item) } : row).sort(compareRows),
  }));
  const failures: FailedKeysRow[] = catalog.failures.map(failure => ({ ...failure, retry: () => { void retryRow(failure.plugin); } }));
  return { ...modal, keyDown, update, reload, ...catalog, failures };
}

export function useKeyForm(required: KeysHost & { addons: KeysApi; row: KeyCard; update: UpdateKey }) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const [warning, setWarning] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (active.current) return;
    const { card } = required.row;
    const { values, valid } = readCardForm({ event, card });
    setWarning(false);
    if (!valid) {
      setOutcome({ ok: false, message: 'The key does not match the required format.' }); return;
    }
    const controller = required.runtime.abort();
    active.current = controller;
    setBusy(true); setOutcome(null);
    try {
      const result = await saveKey({ ...required, values, signal: controller.signal });
      if (!result.ok) throw new Error('Save unconfirmed.');
      if (controller.signal.aborted) return;
      const refreshed = await refreshKeyStatus({ ...required, signal: controller.signal }).catch(() => /* Failure to refresh status does not undo a completed save. */ ({ ...required.row, saved: null }));
      if (controller.signal.aborted) return;
      required.update(refreshed);
      setOutcome({ ok: true, message: refreshed.saved === true ? 'Credential saved.' : 'Credential saved. Status could not be confirmed.' });
    } catch { /* A reload is needed to confirm the saved key. */ if (!controller.signal.aborted) setOutcome({ ok: false, message: 'Save could not be confirmed. Reopen API keys to check status.' }); }
    finally { if (!controller.signal.aborted) { active.current = null; setBusy(false); } }
  };
  const checkFormat = (event: FocusEvent<HTMLInputElement>): void => {
    const length = event.currentTarget.value.trim().length;
    setWarning(length > 0 && length < MIN_PLAUSIBLE_API_KEY_LENGTH);
  };
  return { fields: cardFields({ card: required.row.card, busy, prefix: 'api-keys-' }), submit, busy, outcome, warning, checkFormat };
}

