import { useEffect, useRef, useState } from 'react';
import type { FocusEvent, FormEvent, KeyboardEvent } from 'react';
import { MIN_PLAUSIBLE_API_KEY_LENGTH } from '@jini-ai/ui';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import type { AddonSummary, CredentialCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { cardFields, readCardForm } from '../../shared/integrations/credential-form.js';
import { compareRows, readKeysCatalog, refreshKeyStatus, saveKey } from './api-keys.rules.js';
import type { KeyCard, KeysApi, KeysRow } from './api-keys.rules.js';

export type UpdateKey = (row: KeyCard) => void;
type Catalog = { rows: KeysRow[]; pending: AddonSummary[]; message: string };
const loadingCatalog: Catalog = { rows: [], pending: [], message: 'Loading API keys…' };

export type KeysHost = { api: StudioApiPort; runtime: StudioRuntime };

export function useApiKeysDialog(required: KeysHost & { close(): void }) {
  const modal = useNativeDialog({ open: true, title: '', onClose: required.close, className: 'om-keys-dialog', agentHandle: false });
  const [catalog, setCatalog] = useState(loadingCatalog);
  useEffect(() => {
    const active = required.runtime.abort();
    const addons = required.api.addons;
    const failure = 'API keys could not be loaded.';
    if (!addons) { setCatalog({ ...loadingCatalog, message: failure }); return; }
    setCatalog(loadingCatalog);
    const finish = ({ complete }: { complete: boolean }) => {
      if (active.signal.aborted) return;
      setCatalog(current => ({ ...current, pending: [], message: !complete ? failure : current.rows.length ? '' : 'No enabled plugins need credentials.' }));
    };
    void readKeysCatalog({ addons, signal: active.signal }, {
      onCatalog({ plugins }) { setCatalog(current => ({ ...current, pending: plugins })); },
      onRow({ pluginId, row }) {
        setCatalog(current => ({ rows: row ? [...current.rows, row].sort(compareRows) : current.rows,
          pending: current.pending.filter(plugin => plugin.id !== pluginId), message: row ? '' : current.message }));
      },
    }).then(complete => finish({ complete }), () => finish({ complete: false }));
    return () => active.abort();
  }, [required.api, required.runtime]);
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
  return { ...modal, keyDown, update, ...catalog };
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
      if (!result) throw new Error('Save unconfirmed.');
      if (controller.signal.aborted) return;
      const refreshed = await refreshKeyStatus({ ...required, signal: controller.signal }).catch(() => ({ ...required.row, saved: null }));
      if (controller.signal.aborted) return;
      required.update(refreshed);
      setOutcome({ ok: true, message: refreshed.saved === true ? 'Credential saved.' : 'Credential saved. Status could not be confirmed.' });
    } catch { if (!controller.signal.aborted) setOutcome({ ok: false, message: 'Save could not be confirmed. Reopen API keys to check status.' }); }
    finally { if (!controller.signal.aborted) { active.current = null; setBusy(false); } }
  };
  const checkFormat = (event: FocusEvent<HTMLInputElement>): void => {
    const length = event.currentTarget.value.trim().length;
    setWarning(length > 0 && length < MIN_PLAUSIBLE_API_KEY_LENGTH);
  };
  return { fields: cardFields({ card: required.row.card, busy, prefix: 'api-keys-' }), submit, busy, outcome, warning, checkFormat };
}

